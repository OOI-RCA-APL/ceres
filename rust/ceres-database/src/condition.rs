//! Filter conditions, the `where` tree every filter is written in.
//!
//! A condition maps fields to criteria, `{data.depth: {gt: 10}, level: {ge: warning}}`, and
//! `and`, `or` and `not` combine conditions. One parser reads the tree from JSON or YAML,
//! and the same tree compiles to SQL for each dialect and runs in memory for live
//! streams, so the two always answer alike.
//!
//! Every criterion except `exists: false` fails on a field the record does not hold, and `not`
//! is the plain complement of what it holds. A data field compares by JSON kind, so `"10"`
//! never equals `10`, and numbers compare exactly. The `i` text operators fold ASCII case
//! only, the one folding SQLite, PostgreSQL and Rust share.

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::HashMap;

use ceres_entities::{Address, FieldFamily, FilterField, OperationKind, latin1, split_field_name};
use chrono::{Duration, NaiveDateTime, Timelike};
use sea_query::{Alias, Expr, ExprTrait, Func, SimpleExpr, Value as Bound};
use serde_json::value::RawValue;
use serde_json::{Map, Number, Value};
use uuid::Uuid;

use crate::credentials::normalize_email;
use crate::dynamic::Table;
use crate::filter::{
    Refusal, SqlDialect, bytes_match, clock_part, holds, id_value, level_position, like_escape,
    match_bytes_patterns, match_text_patterns, parse_duration, parse_timestamp, record_timestamp,
    shape_condition, text_matches, timestamp_value, with_wildcards,
};
use crate::path::{FieldPath, JsonKind};
use crate::records::{Computed, Schema};
use crate::selector::AddressSelector;

/// One filter: criteria on fields combined with `and`, `or` and `not`.
#[derive(Clone, Debug, PartialEq)]
pub enum Condition {
    /// Every condition holds, true when empty.
    And(Vec<Condition>),
    /// At least one condition holds, false when empty.
    Or(Vec<Condition>),
    Not(Box<Condition>),
    Field(Subject, Criterion),
}

/// What a criterion reads from a record.
#[derive(Clone, Debug, PartialEq)]
pub enum Subject {
    /// A column the record stores.
    Column(&'static FilterField),
    /// A shape of a column, such as a variable's name being internal.
    Computed(Computed),
    /// The time since the record's timestamp, which compiles to bounds on the timestamp.
    Age(&'static FilterField),
    /// The hour or minute of the record's timestamp, in UTC.
    Clock(&'static FilterField, ClockPart),
    /// A value inside a JSON column.
    Data(FieldPath),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ClockPart {
    Hour,
    Minute,
}

/// What one subject's value must satisfy.
#[derive(Clone, Debug, PartialEq)]
pub enum Criterion {
    /// Every criterion holds, the operators of one map.
    And(Vec<Criterion>),
    Or(Vec<Criterion>),
    Not(Box<Criterion>),
    Compare(Comparison, Operand),
    /// The value equals one of these, false when empty.
    OneOf(Vec<Operand>),
    /// The value is present and equals none of these.
    NoneOf(Vec<Operand>),
    Text(TextCriterion),
    /// Whether the record holds the value at all, a JSON `null` counting as held.
    Exists(bool),
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Comparison {
    Equal,
    NotEqual,
    Less,
    LessOrEqual,
    Greater,
    GreaterOrEqual,
}

impl Comparison {
    fn admits(self, ordering: Ordering) -> bool {
        match self {
            Self::Equal => ordering == Ordering::Equal,
            Self::NotEqual => ordering != Ordering::Equal,
            Self::Less => ordering == Ordering::Less,
            Self::LessOrEqual => ordering != Ordering::Greater,
            Self::Greater => ordering == Ordering::Greater,
            Self::GreaterOrEqual => ordering != Ordering::Less,
        }
    }

    /// The comparison with its sides swapped, `a < b` being `b > a`.
    fn flipped(self) -> Self {
        match self {
            Self::Less => Self::Greater,
            Self::LessOrEqual => Self::GreaterOrEqual,
            Self::Greater => Self::Less,
            Self::GreaterOrEqual => Self::LessOrEqual,
            other => other,
        }
    }

    fn sql(self, left: impl Into<SimpleExpr>, right: impl Into<SimpleExpr>) -> SimpleExpr {
        let left: SimpleExpr = left.into();
        match self {
            Self::Equal => left.eq(right),
            Self::NotEqual => left.ne(right),
            Self::Less => left.lt(right),
            Self::LessOrEqual => left.lte(right),
            Self::Greater => left.gt(right),
            Self::GreaterOrEqual => left.gte(right),
        }
    }
}

/// A match on text: whole or in part, exact or folding ASCII case.
#[derive(Clone, Debug, PartialEq)]
pub struct TextCriterion {
    pub operation: TextOperation,
    pub folded: bool,
    pub pattern: String,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TextOperation {
    Equal,
    /// The value is present and differs.
    NotEqual,
    Contains,
    StartsWith,
    EndsWith,
}

impl TextOperation {
    /// The matching kind of a partial operation, `None` for whole-value ones.
    fn kind(self) -> Option<OperationKind> {
        match self {
            Self::Contains => Some(OperationKind::Contains),
            Self::StartsWith => Some(OperationKind::Prefix),
            Self::EndsWith => Some(OperationKind::Suffix),
            Self::Equal | Self::NotEqual => None,
        }
    }
}

/// A value a criterion compares against, typed by its subject's domain.
#[derive(Clone, Debug, PartialEq)]
pub enum Operand {
    Text(String),
    Uuid(Uuid),
    Time(NaiveDateTime),
    Duration(Duration),
    /// A level by name, ordered by severity.
    Level(String),
    Bytes(Vec<u8>),
    Boolean(bool),
    Selector(Selector),
    Integer(u32),
    /// A JSON value: a data field's, or a whole value column's.
    Json(Value),
}

/// An address selector with the text it was written as.
#[derive(Clone, Debug, PartialEq)]
pub struct Selector {
    text: String,
    selector: AddressSelector,
}

/// What a condition is evaluated against besides the record: one clock for the whole
/// query, and the root relative addresses resolve under.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Evaluation<'a> {
    pub now: NaiveDateTime,
    pub root: Option<&'a str>,
}

/// The operators an operator map takes, with their written names.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Operator {
    Compare(Comparison),
    Text(TextOperation, bool),
    Exists,
}

const OPERATORS: [(&str, Operator); 15] = [
    ("eq", Operator::Compare(Comparison::Equal)),
    ("ne", Operator::Compare(Comparison::NotEqual)),
    ("lt", Operator::Compare(Comparison::Less)),
    ("le", Operator::Compare(Comparison::LessOrEqual)),
    ("gt", Operator::Compare(Comparison::Greater)),
    ("ge", Operator::Compare(Comparison::GreaterOrEqual)),
    ("contains", Operator::Text(TextOperation::Contains, false)),
    (
        "starts-with",
        Operator::Text(TextOperation::StartsWith, false),
    ),
    ("ends-with", Operator::Text(TextOperation::EndsWith, false)),
    ("ieq", Operator::Text(TextOperation::Equal, true)),
    ("ine", Operator::Text(TextOperation::NotEqual, true)),
    ("icontains", Operator::Text(TextOperation::Contains, true)),
    (
        "istarts-with",
        Operator::Text(TextOperation::StartsWith, true),
    ),
    ("iends-with", Operator::Text(TextOperation::EndsWith, true)),
    ("exists", Operator::Exists),
];

/// The symbols the one-condition form also takes for comparisons.
const SYMBOLS: [(&str, Comparison); 7] = [
    ("!=", Comparison::NotEqual),
    ("<=", Comparison::LessOrEqual),
    (">=", Comparison::GreaterOrEqual),
    ("==", Comparison::Equal),
    ("=", Comparison::Equal),
    ("<", Comparison::Less),
    (">", Comparison::Greater),
];

impl Operator {
    fn named(name: &str) -> Option<Self> {
        OPERATORS
            .iter()
            .find(|(written, _)| *written == name)
            .map(|(_, operator)| *operator)
    }

    fn name(self) -> &'static str {
        OPERATORS
            .iter()
            .find(|(_, operator)| *operator == self)
            .map(|(written, _)| *written)
            .expect("every operator is named")
    }
}

/// What a subject's values are, which decides its operators and how operands read.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Domain {
    Uuid,
    Address,
    Time,
    Text,
    Email,
    Choice(&'static [&'static str]),
    Level,
    Bytes,
    Boolean,
    JsonValue,
    PlainAddress,
    Age,
    Clock(u32),
    Computed,
    Data,
}

impl Domain {
    fn equality(self) -> bool {
        !matches!(self, Self::Age)
    }

    fn ordered(self) -> bool {
        matches!(
            self,
            Self::Time | Self::Level | Self::Age | Self::Clock(_) | Self::Data
        )
    }

    fn textual(self) -> bool {
        matches!(
            self,
            Self::Text
                | Self::Email
                | Self::Choice(_)
                | Self::Bytes
                | Self::PlainAddress
                | Self::Data
        )
    }

    /// Whether the domain folds case, which bytes do not since their PostgreSQL index
    /// matches tokenized hex.
    fn folds(self) -> bool {
        self.textual() && self != Self::Bytes
    }

    fn admits(self, operator: Operator) -> bool {
        match (self, operator) {
            (Self::Computed, Operator::Compare(Comparison::Equal)) => true,
            (Self::Computed, _) => false,
            (_, Operator::Exists) => true,
            (_, Operator::Compare(Comparison::Equal | Comparison::NotEqual)) => self.equality(),
            (_, Operator::Compare(_)) => self.ordered(),
            (_, Operator::Text(_, false)) => self.textual(),
            (_, Operator::Text(_, true)) => self.folds(),
        }
    }

    /// The operators this domain takes, as a refusal lists them.
    fn operators(self) -> String {
        OPERATORS
            .iter()
            .filter(|(_, operator)| self.admits(*operator))
            .map(|(name, _)| *name)
            .collect::<Vec<_>>()
            .join(", ")
    }
}

fn invalid(message: impl Into<String>) -> Refusal {
    Refusal::Invalid(message.into())
}

impl Condition {
    /// The canonical JSON form of a condition written against `table`, the form every
    /// front end serializes to, refusing what the table's fields do not take.
    pub fn canonical(table: Table, value: &Value) -> Result<Value, Refusal> {
        let schema = match table {
            Table::Record(table) => table.schema(),
            Table::Entity(table) => table.schema(),
        };
        Ok(Self::parse(schema, value)?.to_json())
    }

    /// Parse a condition from its JSON form, a YAML one converted first.
    ///
    /// A map holds each of its entries, a list each of its items. A text is the
    /// one-condition form, `data.depth > 10`.
    pub fn parse(schema: Schema, value: &Value) -> Result<Self, Refusal> {
        match value {
            Value::Object(entries) => {
                let mut parts = entries
                    .iter()
                    .map(|(key, value)| Self::entry(schema, key, value))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(if parts.len() == 1 {
                    parts.remove(0)
                } else {
                    Self::And(parts)
                })
            }
            Value::Array(items) => {
                let mut parts = items
                    .iter()
                    .map(|item| Self::parse(schema, item))
                    .collect::<Result<Vec<_>, _>>()?;
                Ok(if parts.len() == 1 {
                    parts.remove(0)
                } else {
                    Self::And(parts)
                })
            }
            Value::String(text) => Self::parse_text(schema, text),
            other => Err(invalid(format!(
                "a condition maps fields to criteria, such as {{data.depth: {{gt: 10}}}}, not {other}"
            ))),
        }
    }

    /// Parse a condition from YAML or JSON text.
    pub fn parse_yaml(schema: Schema, text: &str) -> Result<Self, Refusal> {
        let value: Value = yaml_serde::from_str(text)
            .map_err(|error| invalid(format!("invalid condition {text:?}: {error}")))?;
        Self::parse(schema, &value)
    }

    /// Parse the one-condition form, `field operator value`: `data.depth > 10`,
    /// `type = [reading, status]`, `data.alarm exists`. The value reads as YAML.
    pub fn parse_text(schema: Schema, text: &str) -> Result<Self, Refusal> {
        let text = text.trim();
        let (subject, rest) = split_subject(text);
        if subject.is_empty() {
            return Err(invalid(format!("{text:?} does not start with a field")));
        }

        let rest = rest.trim_start();
        let (operator, operand) = SYMBOLS
            .iter()
            .find_map(|(symbol, comparison)| {
                rest.strip_prefix(symbol)
                    .map(|operand| (Operator::Compare(*comparison).name(), operand))
            })
            .or_else(|| {
                let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
                let (word, operand) = rest.split_at(end);
                match word {
                    "missing" => Some(("missing", operand)),
                    word => Operator::named(word).map(|operator| (operator.name(), operand)),
                }
            })
            .ok_or_else(|| invalid(format!("expected an operator after {subject} in {text:?}")))?;

        let operand = operand.trim();
        let criterion = match operator {
            "exists" | "missing" => {
                if !operand.is_empty() {
                    return Err(invalid(format!("{operator} takes no value")));
                }

                Value::Bool(operator == "exists")
            }
            _ => {
                if operand.is_empty() {
                    return Err(invalid(format!(
                        "{text:?} is missing the value to compare with"
                    )));
                }

                // A value YAML refuses, such as `@a:all` with its reserved `@`, is plain text.
                yaml_serde::from_str(operand).unwrap_or_else(|_| Value::from(operand))
            }
        };
        let operator = if operator == "missing" {
            "exists"
        } else {
            operator
        };

        let mut criteria = Map::new();
        criteria.insert(operator.to_string(), criterion);
        Self::entry(schema, subject, &Value::Object(criteria))
    }

    /// One entry of a condition map.
    fn entry(schema: Schema, key: &str, value: &Value) -> Result<Self, Refusal> {
        match key {
            "and" | "or" => {
                let Value::Array(items) = value else {
                    return Err(invalid(format!("{key} takes a list of conditions")));
                };
                let mut parts = items
                    .iter()
                    .map(|item| Self::parse(schema, item))
                    .collect::<Result<Vec<_>, _>>()?;
                // One part means that part, whichever way it was combined.
                if parts.len() == 1 {
                    return Ok(parts.remove(0));
                }

                Ok(if key == "and" {
                    Self::And(parts)
                } else {
                    Self::Or(parts)
                })
            }
            "not" => Ok(Self::Not(Box::new(Self::parse(schema, value)?))),
            "after" | "before" => {
                let field = timestamp_field(schema)?;
                let after = key == "after";
                let text = scalar_text(value)
                    .ok_or_else(|| invalid(format!("{key} takes a time or a duration")))?;
                if let Ok(time) = parse_timestamp(&text) {
                    let comparison = if after {
                        Comparison::GreaterOrEqual
                    } else {
                        Comparison::Less
                    };
                    return Ok(Self::Field(
                        Subject::Column(field),
                        Criterion::Compare(comparison, Operand::Time(time)),
                    ));
                }

                // A duration back from now bounds the age, the form it reads back as.
                let duration = parse_duration(&text).map_err(|_| {
                    invalid(format!("{key}: {text:?} is neither a time nor a duration"))
                })?;
                let comparison = if after {
                    Comparison::LessOrEqual
                } else {
                    Comparison::Greater
                };
                Ok(Self::Field(
                    Subject::Age(field),
                    Criterion::Compare(comparison, Operand::Duration(duration)),
                ))
            }
            key => {
                // A mapping under a bare JSON field holds conditions on the paths inside it,
                // `{data: {depth: {gt: 10}}}` meaning `{data.depth: {gt: 10}}`.
                if let Value::Object(members) = value
                    && schema
                        .fields
                        .iter()
                        .any(|field| field.key == key && field.family == FieldFamily::Json)
                {
                    let mut parts = members
                        .iter()
                        .map(|(path, criteria)| {
                            let joined = if path.starts_with('[') {
                                format!("{key}{path}")
                            } else {
                                format!("{key}.{path}")
                            };
                            Self::entry(schema, &joined, criteria)
                        })
                        .collect::<Result<Vec<_>, _>>()?;
                    return Ok(if parts.len() == 1 {
                        parts.remove(0)
                    } else {
                        Self::And(parts)
                    });
                }

                let subject = Subject::parse(schema, key)?;
                let criterion = subject.criterion(value)?;
                Ok(Self::Field(subject, criterion))
            }
        }
    }

    /// The condition in its canonical JSON form, which parses back to the same tree.
    pub fn to_json(&self) -> Value {
        match self {
            Self::And(parts) => single("and", parts.iter().map(Self::to_json).collect()),
            Self::Or(parts) => single("or", parts.iter().map(Self::to_json).collect()),
            Self::Not(inner) => single("not", inner.to_json()),
            Self::Field(subject, criterion) => single(&subject.text(), criterion.to_json()),
        }
    }

    /// Whether a record satisfies the condition.
    pub(crate) fn holds(&self, record: &RecordView<'_>, evaluation: Evaluation<'_>) -> bool {
        match self {
            Self::And(parts) => parts.iter().all(|part| part.holds(record, evaluation)),
            Self::Or(parts) => parts.iter().any(|part| part.holds(record, evaluation)),
            Self::Not(inner) => !inner.holds(record, evaluation),
            Self::Field(subject, criterion) => {
                let held = subject.read(record);
                criterion.holds(subject, &held, evaluation)
            }
        }
    }

    /// The condition as SQL in one dialect, agreeing with [`Self::holds`].
    ///
    /// A missing value makes a comparison `NULL` in SQL, which filters the row out just
    /// as `false` would, so only `not` needs the `COALESCE` that turns it into `false`.
    /// Everywhere else a column condition stays a plain comparison an index serves.
    pub(crate) fn sql(&self, dialect: SqlDialect, evaluation: Evaluation<'_>) -> SimpleExpr {
        match self {
            Self::And(parts) => all(parts.iter().map(|part| part.sql(dialect, evaluation))),
            Self::Or(parts) => any(parts.iter().map(|part| part.sql(dialect, evaluation))),
            Self::Not(inner) => negated(inner.sql(dialect, evaluation)),
            Self::Field(subject, criterion) => criterion.sql(subject, dialect, evaluation),
        }
    }
}

fn single(key: &str, value: Value) -> Value {
    let mut map = Map::new();
    map.insert(key.to_string(), value);
    Value::Object(map)
}

fn all(parts: impl Iterator<Item = SimpleExpr>) -> SimpleExpr {
    parts
        .reduce(|combined, part| combined.and(part))
        .unwrap_or_else(|| Expr::value(true))
}

fn any(parts: impl Iterator<Item = SimpleExpr>) -> SimpleExpr {
    parts
        .reduce(|combined, part| combined.or(part))
        .unwrap_or_else(|| Expr::value(false))
}

/// The complement of a condition, a `NULL` from a missing value counting as false.
fn negated(condition: SimpleExpr) -> SimpleExpr {
    SimpleExpr::from(Func::coalesce([condition, Expr::value(false)])).not()
}

/// The field at the start of a one-condition text and what follows it.
///
/// A field runs over names, dots and bracketed steps, a quoted key keeping any
/// whitespace or operator character inside it.
fn split_subject(text: &str) -> (&str, &str) {
    let mut quoted = false;
    let mut bracketed = false;
    let mut escaped = false;
    for (index, character) in text.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }

        match character {
            '\\' if quoted => escaped = true,
            '\'' if bracketed => quoted = !quoted,
            '[' if !quoted => bracketed = true,
            ']' if !quoted => bracketed = false,
            _ if quoted || bracketed => {}
            character
                if character.is_ascii_alphanumeric()
                    || character == '_'
                    || character == '-'
                    || character == '.' => {}
            _ => return text.split_at(index),
        }
    }

    (text, "")
}

/// The table's timestamp column, which `age`, `after` and `before` read.
fn timestamp_field(schema: Schema) -> Result<&'static FilterField, Refusal> {
    schema
        .fields
        .iter()
        .find(|field| field.key == "timestamp" && field.family == FieldFamily::Timestamp)
        .ok_or_else(|| invalid(format!("{} have no timestamp", schema.name)))
}

/// A JSON scalar in text form, a number or boolean written as it reads.
fn scalar_text(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => Some(text.clone()),
        Value::Number(number) => Some(number.to_string()),
        Value::Bool(held) => Some(held.to_string()),
        _ => None,
    }
}

impl Subject {
    /// Resolve a written field against a table.
    fn parse(schema: Schema, key: &str) -> Result<Self, Refusal> {
        if key == "age" {
            return Ok(Self::Age(timestamp_field(schema)?));
        }

        let (name, rest) =
            split_field_name(key).ok_or_else(|| invalid(format!("{key:?} is not a field")))?;
        if rest.is_empty()
            && let Some(predicate) = schema
                .computed
                .iter()
                .find(|predicate| predicate.key == name)
        {
            return Ok(Self::Computed(*predicate));
        }

        let Some(field) = schema.fields.iter().find(|field| field.key == name) else {
            // A particle class resolves to its type in Python before a filter reaches here.
            if name == "class" && schema.delegated.contains(&"class") {
                return Err(Refusal::Delegated);
            }

            let known: Vec<&str> = schema.fields.iter().map(|field| field.key).collect();
            return Err(invalid(format!(
                "{} have no field {name:?}, only {}",
                schema.name,
                known.join(", ")
            )));
        };

        match (field.family, rest) {
            (FieldFamily::Json, "") => Err(invalid(format!(
                "name a field inside {name}, such as {name}.value"
            ))),
            (FieldFamily::Json, rest) => {
                // `.age` is kept for the age of a time a data field holds, so a key of that
                // name is written in brackets.
                if rest.ends_with(".age") {
                    return Err(invalid(format!(
                        "write {}['age'] for a field named age, `.age` is reserved",
                        &key[..key.len() - 4]
                    )));
                }

                FieldPath::parse(field.key, rest)
                    .map(Self::Data)
                    .map_err(Refusal::Invalid)
            }
            (FieldFamily::Timestamp, ".hour") => Ok(Self::Clock(field, ClockPart::Hour)),
            (FieldFamily::Timestamp, ".minute") => Ok(Self::Clock(field, ClockPart::Minute)),
            (_, "") => Ok(Self::Column(field)),
            (_, _) => Err(invalid(format!("{name} has no fields inside it"))),
        }
    }

    /// The subject as it is written.
    fn text(&self) -> String {
        match self {
            Self::Column(field) => field.key.to_string(),
            Self::Computed(predicate) => predicate.key.to_string(),
            Self::Age(_) => "age".to_string(),
            Self::Clock(field, ClockPart::Hour) => format!("{}.hour", field.key),
            Self::Clock(field, ClockPart::Minute) => format!("{}.minute", field.key),
            Self::Data(path) => path.text(),
        }
    }

    fn domain(&self) -> Domain {
        match self {
            Self::Column(field) => match field.family {
                FieldFamily::Uuid => Domain::Uuid,
                FieldFamily::Address => Domain::Address,
                FieldFamily::Timestamp => Domain::Time,
                FieldFamily::Text => Domain::Text,
                FieldFamily::Email => Domain::Email,
                FieldFamily::Values(values) => Domain::Choice(values),
                FieldFamily::Level => Domain::Level,
                FieldFamily::Bytes => Domain::Bytes,
                FieldFamily::Json => Domain::Data,
                FieldFamily::Boolean => Domain::Boolean,
                FieldFamily::JsonValue => Domain::JsonValue,
                FieldFamily::PlainAddress => Domain::PlainAddress,
            },
            Self::Computed(_) => Domain::Computed,
            Self::Age(_) => Domain::Age,
            Self::Clock(_, ClockPart::Hour) => Domain::Clock(24),
            Self::Clock(_, ClockPart::Minute) => Domain::Clock(60),
            Self::Data(_) => Domain::Data,
        }
    }

    /// Parse the criteria written for this subject: a value, a list of values, or an
    /// operator map.
    fn criterion(&self, value: &Value) -> Result<Criterion, Refusal> {
        match value {
            Value::Object(operators) => self.operator_map(operators),
            value => self.operator(Operator::Compare(Comparison::Equal), value),
        }
    }

    fn operator_map(&self, operators: &Map<String, Value>) -> Result<Criterion, Refusal> {
        if operators.is_empty() {
            return Err(invalid(format!(
                "{} has an empty operator map, name one such as eq",
                self.text()
            )));
        }

        let mut criteria = operators
            .iter()
            .map(|(name, value)| match name.as_str() {
                "and" | "or" => {
                    let Value::Array(items) = value else {
                        return Err(invalid(format!("{name} takes a list of criteria")));
                    };
                    let criteria = items
                        .iter()
                        .map(|item| self.criterion(item))
                        .collect::<Result<Vec<_>, _>>()?;
                    Ok(if name == "and" {
                        Criterion::And(criteria)
                    } else {
                        Criterion::Or(criteria)
                    })
                }
                "not" => Ok(Criterion::Not(Box::new(self.criterion(value)?))),
                name => {
                    let operator = Operator::named(name).ok_or_else(|| {
                        invalid(format!(
                            "unknown operator {name:?}, {} takes {}",
                            self.text(),
                            self.domain().operators()
                        ))
                    })?;
                    self.operator(operator, value)
                }
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(if criteria.len() == 1 {
            criteria.remove(0)
        } else {
            Criterion::And(criteria)
        })
    }

    /// One operator's criterion, a list in its value meaning any of them (none of them for
    /// `ne` and `ine`).
    fn operator(&self, operator: Operator, value: &Value) -> Result<Criterion, Refusal> {
        let domain = self.domain();
        if !domain.admits(operator) {
            return Err(invalid(format!(
                "{} does not take {}, only {}",
                self.text(),
                operator.name(),
                domain.operators()
            )));
        }

        match operator {
            Operator::Exists => match value {
                Value::Bool(held) => Ok(Criterion::Exists(*held)),
                _ => Err(invalid("exists takes true or false")),
            },
            Operator::Compare(comparison) => {
                let Value::Array(items) = value else {
                    let operand = self.operand(value)?;
                    // A data field orders numbers and text, the kinds with an order.
                    if !matches!(comparison, Comparison::Equal | Comparison::NotEqual)
                        && matches!(&operand, Operand::Json(json) if !(json.is_number() || json.is_string()))
                    {
                        return Err(invalid(format!(
                            "{} compares a number or text",
                            operator.name()
                        )));
                    }

                    return Ok(Criterion::Compare(comparison, operand));
                };
                let mut operands = items
                    .iter()
                    .map(|item| self.listed_operand(item))
                    .collect::<Result<Vec<_>, _>>()?;
                match comparison {
                    Comparison::Equal if operands.len() == 1 => {
                        Ok(Criterion::Compare(comparison, operands.remove(0)))
                    }
                    Comparison::Equal => Ok(Criterion::OneOf(operands)),
                    Comparison::NotEqual if operands.len() == 1 => {
                        Ok(Criterion::Compare(comparison, operands.remove(0)))
                    }
                    Comparison::NotEqual => Ok(Criterion::NoneOf(operands)),
                    _ => Err(invalid(format!(
                        "{} compares one value, not a list",
                        operator.name()
                    ))),
                }
            }
            Operator::Text(operation, folded) => {
                let pattern = |value: &Value| {
                    let text = match (domain, value) {
                        (Domain::Data, Value::String(text)) => Some(text.clone()),
                        (Domain::Data, _) => None,
                        (_, value) => scalar_text(value),
                    };
                    let pattern =
                        text.ok_or_else(|| invalid(format!("{} takes text", operator.name())))?;
                    Ok::<_, Refusal>(Criterion::Text(TextCriterion {
                        operation,
                        // An email address always compares folded, as it is stored.
                        folded: folded || domain == Domain::Email,
                        pattern,
                    }))
                };
                let Value::Array(items) = value else {
                    return pattern(value);
                };
                let mut criteria = items.iter().map(pattern).collect::<Result<Vec<_>, _>>()?;
                Ok(match (operation, criteria.len()) {
                    (_, 1) => criteria.remove(0),
                    (TextOperation::NotEqual, _) => Criterion::And(criteria),
                    _ => Criterion::Or(criteria),
                })
            }
        }
    }

    /// An operand inside a list, where a nested list is one whole array of a data field.
    fn listed_operand(&self, value: &Value) -> Result<Operand, Refusal> {
        match (self.domain(), value) {
            (Domain::Data, Value::Array(_)) => {
                whole_array(value)?;
                Ok(Operand::Json(value.clone()))
            }
            (_, Value::Array(_)) => Err(invalid(format!(
                "{} compares single values, not lists inside lists",
                self.text()
            ))),
            _ => self.operand(value),
        }
    }

    /// One operand, read by this subject's domain.
    fn operand(&self, value: &Value) -> Result<Operand, Refusal> {
        let subject = self.text();
        let text = || {
            scalar_text(value).ok_or_else(|| invalid(format!("{subject} compares single values")))
        };
        let operand = match self.domain() {
            Domain::Uuid => Operand::Uuid(
                text()?
                    .parse()
                    .map_err(|_| invalid(format!("invalid UUID {value}")))?,
            ),
            Domain::Address => {
                let text = text()?;
                let mut selector = AddressSelector::default();
                selector.push(&text).map_err(Refusal::Invalid)?;
                Operand::Selector(Selector { text, selector })
            }
            Domain::Time => Operand::Time(parse_timestamp(&text()?)?),
            Domain::Text => Operand::Text(text()?),
            Domain::Email => Operand::Text(
                normalize_email(&text()?)
                    .ok_or_else(|| invalid(format!("invalid email address {value}")))?,
            ),
            Domain::Choice(choices) => {
                let text = text()?;
                if !choices.contains(&text.as_str()) {
                    return Err(invalid(format!(
                        "invalid {subject} {text:?}, one of {}",
                        choices.join(", ")
                    )));
                }

                Operand::Text(text)
            }
            Domain::Level => {
                let text = text()?;
                level_position(&text).ok_or_else(|| invalid(format!("invalid level {text:?}")))?;
                Operand::Level(text)
            }
            Domain::Bytes => Operand::Bytes(latin1::encode(&text()?)),
            Domain::Boolean | Domain::Computed => match value {
                Value::Bool(held) => Operand::Boolean(*held),
                _ => return Err(invalid(format!("{subject} takes true or false"))),
            },
            Domain::JsonValue => Operand::Json(value.clone()),
            Domain::PlainAddress => {
                let text = text()?;
                Address::parse(&text).map_err(Refusal::Invalid)?;
                Operand::Text(text)
            }
            Domain::Age => Operand::Duration(parse_duration(&text()?)?),
            Domain::Clock(cap) => {
                let bound = value
                    .as_u64()
                    .filter(|bound| *bound <= u64::from(cap))
                    .ok_or_else(|| {
                        invalid(format!("{subject} takes a whole number up to {cap}"))
                    })?;
                Operand::Integer(bound as u32)
            }
            Domain::Data => match value {
                Value::Object(_) => {
                    return Err(invalid(format!(
                        "compare {subject} by the fields inside it, such as {subject}.field"
                    )));
                }
                Value::Array(_) => {
                    return Err(invalid(
                        "a list means one of its values, so match the whole array as [[...]]",
                    ));
                }
                value => Operand::Json(value.clone()),
            },
        };
        Ok(operand)
    }

    /// The value this subject reads from a record.
    fn read(&self, record: &RecordView<'_>) -> Held {
        match self {
            Self::Column(field) => record.column(field),
            Self::Computed(predicate) => Held::Boolean(
                record
                    .raw(predicate.column)
                    .is_some_and(|raw| holds(predicate.shape, raw)),
            ),
            Self::Age(field) => record.column(field),
            Self::Clock(field, part) => match record.column(field) {
                Held::Stamp(stamp) => Held::Integer(match part {
                    ClockPart::Hour => stamp.hour(),
                    ClockPart::Minute => stamp.minute(),
                }),
                _ => Held::Missing,
            },
            Self::Data(path) => record
                .json(path.column, |column| path.walk(column).cloned())
                .map_or(Held::Missing, Held::Json),
        }
    }
}

/// Check that a whole-array operand holds only scalars and arrays.
fn whole_array(value: &Value) -> Result<(), Refusal> {
    match value {
        Value::Object(_) => Err(invalid("an array to match holds no objects")),
        Value::Array(items) => items.iter().try_for_each(whole_array),
        _ => Ok(()),
    }
}

impl Operand {
    fn to_json(&self) -> Value {
        match self {
            Self::Text(text) | Self::Level(text) => Value::String(text.clone()),
            Self::Uuid(id) => Value::String(id.to_string()),
            Self::Time(time) => {
                Value::String(time.and_utc().format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string())
            }
            Self::Duration(duration) => Value::String(duration_text(*duration)),
            Self::Bytes(bytes) => Value::String(latin1::decode(bytes)),
            Self::Boolean(held) => Value::Bool(*held),
            Self::Selector(selector) => Value::String(selector.text.clone()),
            Self::Integer(bound) => Value::from(*bound),
            Self::Json(value) => value.clone(),
        }
    }
}

/// A duration in the largest unit that divides it, so it reads back exactly.
fn duration_text(duration: Duration) -> String {
    let microseconds = duration.num_microseconds().unwrap_or(i64::MAX);
    const UNITS: [(&str, i64); 6] = [
        ("d", 86_400_000_000),
        ("h", 3_600_000_000),
        ("m", 60_000_000),
        ("s", 1_000_000),
        ("ms", 1_000),
        ("us", 1),
    ];
    let (unit, size) = UNITS
        .iter()
        .find(|(_, size)| microseconds % size == 0)
        .expect("every duration divides into microseconds");
    format!("{}{unit}", microseconds / size)
}

impl Criterion {
    fn to_json(&self) -> Value {
        match self {
            Self::And(criteria) => {
                // Distinct operators merge into one map, repeats keep their own maps.
                let mut merged = Map::new();
                for criterion in criteria {
                    let Value::Object(entries) = criterion.to_json() else {
                        unreachable!("a criterion serializes to an operator map");
                    };
                    for (key, value) in entries {
                        if merged.contains_key(&key) {
                            return single("and", criteria.iter().map(Self::to_json).collect());
                        }

                        merged.insert(key, value);
                    }
                }

                Value::Object(merged)
            }
            Self::Or(criteria) => single("or", criteria.iter().map(Self::to_json).collect()),
            Self::Not(criterion) => single("not", criterion.to_json()),
            Self::Compare(comparison, operand) => {
                let name = Operator::Compare(*comparison).name();
                let value = match operand {
                    // A lone array is a whole value only inside a list.
                    Operand::Json(Value::Array(_)) => Value::Array(vec![operand.to_json()]),
                    operand => operand.to_json(),
                };
                single(name, value)
            }
            Self::OneOf(operands) => single(
                "eq",
                Value::Array(operands.iter().map(Operand::to_json).collect()),
            ),
            Self::NoneOf(operands) => single(
                "ne",
                Value::Array(operands.iter().map(Operand::to_json).collect()),
            ),
            Self::Text(criterion) => single(
                Operator::Text(criterion.operation, criterion.folded).name(),
                Value::String(criterion.pattern.clone()),
            ),
            Self::Exists(held) => single("exists", Value::Bool(*held)),
        }
    }

    fn holds(&self, subject: &Subject, held: &Held, evaluation: Evaluation<'_>) -> bool {
        match self {
            Self::And(criteria) => criteria
                .iter()
                .all(|criterion| criterion.holds(subject, held, evaluation)),
            Self::Or(criteria) => criteria
                .iter()
                .any(|criterion| criterion.holds(subject, held, evaluation)),
            Self::Not(criterion) => !criterion.holds(subject, held, evaluation),
            Self::Exists(wanted) => matches!(held, Held::Missing) != *wanted,
            _ if matches!(held, Held::Missing) => false,
            // A value of another kind differs, so only equality can fail it.
            Self::Compare(Comparison::NotEqual, operand) => {
                compare(subject, held, operand, evaluation) != Some(Ordering::Equal)
            }
            Self::Compare(comparison, operand) => compare(subject, held, operand, evaluation)
                .is_some_and(|ordering| comparison.admits(ordering)),
            Self::OneOf(operands) => operands.iter().any(|operand| {
                compare(subject, held, operand, evaluation) == Some(Ordering::Equal)
            }),
            Self::NoneOf(operands) => operands.iter().all(|operand| {
                compare(subject, held, operand, evaluation) != Some(Ordering::Equal)
            }),
            Self::Text(criterion) => criterion.holds(held),
        }
    }

    fn sql(
        &self,
        subject: &Subject,
        dialect: SqlDialect,
        evaluation: Evaluation<'_>,
    ) -> SimpleExpr {
        match self {
            Self::And(criteria) => all(criteria
                .iter()
                .map(|criterion| criterion.sql(subject, dialect, evaluation))),
            Self::Or(criteria) => any(criteria
                .iter()
                .map(|criterion| criterion.sql(subject, dialect, evaluation))),
            Self::Not(criterion) => negated(criterion.sql(subject, dialect, evaluation)),
            Self::Exists(wanted) => {
                let present = presence(subject, dialect);
                if *wanted { present } else { negated(present) }
            }
            Self::Compare(comparison, operand) => {
                compare_sql(subject, *comparison, operand, dialect, evaluation)
            }
            Self::OneOf(operands) => one_of_sql(subject, operands, dialect, evaluation),
            Self::NoneOf(operands) => presence(subject, dialect)
                .and(negated(one_of_sql(subject, operands, dialect, evaluation))),
            Self::Text(criterion) => criterion.sql(subject, dialect),
        }
    }
}

impl TextCriterion {
    /// Fold ASCII case when this criterion folds.
    fn folded<'a>(&self, text: &'a str) -> std::borrow::Cow<'a, str> {
        if self.folded {
            std::borrow::Cow::Owned(text.to_ascii_lowercase())
        } else {
            std::borrow::Cow::Borrowed(text)
        }
    }

    fn holds(&self, held: &Held) -> bool {
        if let Held::Bytes(bytes) = held {
            let pattern = latin1::encode(&self.pattern);
            return match self.operation {
                TextOperation::Equal => *bytes == pattern,
                TextOperation::NotEqual => *bytes != pattern,
                operation => bytes_match(
                    bytes,
                    operation.kind().expect("partial operations have a kind"),
                    &pattern,
                ),
            };
        }

        let text = match held {
            Held::Text(text) | Held::Json(Value::String(text)) => Some(text.as_str()),
            _ => None,
        };
        let Some(text) = text else {
            // Any other value differs from a text, and matches no part of one.
            return self.operation == TextOperation::NotEqual;
        };

        let (text, pattern) = (self.folded(text), self.folded(&self.pattern));
        match self.operation {
            TextOperation::Equal => text == pattern,
            TextOperation::NotEqual => text != pattern,
            operation => text_matches(
                &text,
                operation.kind().expect("partial operations have a kind"),
                &pattern,
            ),
        }
    }

    fn sql(&self, subject: &Subject, dialect: SqlDialect) -> SimpleExpr {
        if let Subject::Column(field) = subject
            && field.family == FieldFamily::Bytes
        {
            let column = Expr::col(Alias::new(field.key));
            let pattern = latin1::encode(&self.pattern);
            return match self.operation {
                TextOperation::Equal => column.eq(pattern),
                TextOperation::NotEqual => column.ne(pattern),
                operation => match_bytes_patterns(
                    field.key,
                    operation.kind().expect("partial operations have a kind"),
                    &[pattern],
                    dialect,
                ),
            };
        }

        let text = match subject {
            Subject::Data(path) => path.target(dialect).text(),
            subject => subject_column(subject),
        };
        if self.operation == TextOperation::NotEqual {
            let equal = Self {
                operation: TextOperation::Equal,
                ..self.clone()
            };
            return presence(subject, dialect).and(negated(equal.sql(subject, dialect)));
        }

        if self.folded {
            return folded_match(text, self.operation, &self.pattern, dialect);
        }

        match self.operation.kind() {
            None => text.eq(self.pattern.clone()),
            // An empty pattern matches every text, and the shared pattern builder would
            // also grant a missing value.
            Some(_) if self.pattern.is_empty() => text.is_not_null(),
            Some(kind) => match_text_patterns(
                text,
                kind,
                std::slice::from_ref(&self.pattern),
                dialect,
                false,
            ),
        }
    }
}

/// A text matched folding ASCII case only, the one folding every backend shares.
///
/// SQLite's `lower` and `LIKE` fold ASCII alone. PostgreSQL's `ILIKE` folds by its
/// locale, so it narrows first, keeping its trigram index, and an ASCII `translate`
/// rechecks what it admitted.
fn folded_match(
    subject: SimpleExpr,
    operation: TextOperation,
    pattern: &str,
    dialect: SqlDialect,
) -> SimpleExpr {
    let escaped = like_escape(&pattern.to_ascii_lowercase());
    let pattern = match operation.kind() {
        Some(kind) => with_wildcards(escaped, kind, '%'),
        None => escaped,
    };
    match dialect {
        SqlDialect::SqliteText => Expr::cust_with_exprs(
            "lower(?) LIKE ? ESCAPE '^'",
            [subject, Expr::val(pattern).into()],
        ),
        SqlDialect::Postgres => Expr::cust_with_exprs(
            "$1 ILIKE $2 ESCAPE '^' AND translate($3, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', \
             'abcdefghijklmnopqrstuvwxyz') LIKE $4 ESCAPE '^'",
            [
                subject.clone(),
                Expr::val(pattern.clone()).into(),
                subject,
                Expr::val(pattern).into(),
            ],
        ),
    }
}

/// The column a non-data subject reads.
fn subject_column(subject: &Subject) -> SimpleExpr {
    let key = match subject {
        Subject::Column(field) | Subject::Age(field) | Subject::Clock(field, _) => field.key,
        Subject::Computed(predicate) => predicate.column,
        Subject::Data(path) => path.column,
    };
    Expr::col(Alias::new(key)).into()
}

/// Whether the record holds the subject's value.
fn presence(subject: &Subject, dialect: SqlDialect) -> SimpleExpr {
    match subject {
        Subject::Data(path) => path.target(dialect).kind().is_not_null(),
        Subject::Computed(_) => Expr::value(true),
        subject => subject_column(subject).is_not_null(),
    }
}

/// One value compared against a subject's, as SQL.
fn compare_sql(
    subject: &Subject,
    comparison: Comparison,
    operand: &Operand,
    dialect: SqlDialect,
    evaluation: Evaluation<'_>,
) -> SimpleExpr {
    match (subject, operand) {
        (Subject::Data(path), operand) => {
            let Operand::Json(value) = operand else {
                unreachable!("a data field takes JSON operands");
            };
            let target = path.target(dialect);
            match comparison {
                Comparison::Equal => json_equals(path, value, dialect),
                Comparison::NotEqual => target
                    .kind()
                    .is_not_null()
                    .and(negated(json_equals(path, value, dialect))),
                ordered => match value {
                    Value::Number(number) => {
                        ordered.sql(target.number(), number_operand(number, dialect))
                    }
                    Value::String(text) => ordered.sql(target.ordered_text(), text.clone()),
                    // Parsing refuses ordering on other kinds.
                    _ => Expr::value(false),
                },
            }
        }
        (Subject::Computed(predicate), Operand::Boolean(wanted)) => {
            let shape = shape_condition(*predicate, dialect);
            let held = if *wanted { shape } else { shape.not() };
            match comparison {
                Comparison::NotEqual => held.not(),
                _ => held,
            }
        }
        (Subject::Column(_), Operand::Selector(selector)) => {
            let condition = selector_sql(subject, [selector], dialect, evaluation);
            match comparison {
                Comparison::NotEqual => condition.not(),
                _ => condition,
            }
        }
        (Subject::Column(field), Operand::Level(name)) if field.family == FieldFamily::Level => {
            let position = level_position(name).expect("parsing admits known levels");
            let levels = <ceres_entities::Level as ceres_entities::FilterValues>::VALUES;
            let qualifying = levels
                .iter()
                .enumerate()
                .filter(|(index, _)| comparison.admits(index.cmp(&position)))
                .map(|(_, level)| Bound::from(*level));
            subject_column(subject).is_in(qualifying)
        }
        (Subject::Column(field), Operand::Json(value))
            if field.family == FieldFamily::JsonValue =>
        {
            // A value column compares on its serialized text, as the column stores it.
            comparison.sql(
                Expr::col(Alias::new(field.key)).cast_as(Alias::new("TEXT")),
                value.to_string(),
            )
        }
        (Subject::Age(field), Operand::Duration(duration)) => {
            // `age < 1h` is `timestamp > now - 1h`, the form an index serves.
            let bound = timestamp_value(evaluation.now - *duration, dialect);
            comparison
                .flipped()
                .sql(Expr::col(Alias::new(field.key)), bound)
        }
        (Subject::Clock(field, part), Operand::Integer(bound)) => {
            let value = match part {
                ClockPart::Hour => clock_part(field.key, "hour", "%H", dialect),
                ClockPart::Minute => clock_part(field.key, "minute", "%M", dialect),
            };
            comparison.sql(value, i64::from(*bound))
        }
        (subject, operand) => {
            comparison.sql(subject_column(subject), column_value(operand, dialect))
        }
    }
}

/// A plain column operand in its bound form.
fn column_value(operand: &Operand, dialect: SqlDialect) -> Bound {
    match operand {
        Operand::Text(text) | Operand::Level(text) => Bound::from(text.clone()),
        Operand::Uuid(id) => id_value(*id, dialect),
        Operand::Time(time) => timestamp_value(*time, dialect),
        Operand::Bytes(bytes) => Bound::from(bytes.clone()),
        Operand::Boolean(held) => Bound::from(*held),
        Operand::Integer(bound) => Bound::from(i64::from(*bound)),
        Operand::Duration(_) | Operand::Selector(_) | Operand::Json(_) => {
            unreachable!("these operands compile through their own subjects")
        }
    }
}

/// The subject equal to any of several operands.
fn one_of_sql(
    subject: &Subject,
    operands: &[Operand],
    dialect: SqlDialect,
    evaluation: Evaluation<'_>,
) -> SimpleExpr {
    if operands.is_empty() {
        return Expr::value(false);
    }

    match subject {
        // Selectors join into one, whose segments already mean any of them.
        Subject::Column(_) if matches!(operands[0], Operand::Selector(_)) => selector_sql(
            subject,
            operands.iter().map(|operand| match operand {
                Operand::Selector(selector) => selector,
                _ => unreachable!("an address list holds only selectors"),
            }),
            dialect,
            evaluation,
        ),
        Subject::Column(field)
            if !matches!(field.family, FieldFamily::JsonValue | FieldFamily::Level) =>
        {
            subject_column(subject).is_in(
                operands
                    .iter()
                    .map(|operand| column_value(operand, dialect)),
            )
        }
        subject => any(operands
            .iter()
            .map(|operand| compare_sql(subject, Comparison::Equal, operand, dialect, evaluation))),
    }
}

/// An address column matching any of several selectors.
fn selector_sql<'a>(
    subject: &Subject,
    selectors: impl IntoIterator<Item = &'a Selector>,
    dialect: SqlDialect,
    evaluation: Evaluation<'_>,
) -> SimpleExpr {
    let Subject::Column(field) = subject else {
        unreachable!("selectors compare address columns");
    };
    let mut combined = AddressSelector::default();
    for selector in selectors {
        combined
            .push(&selector.text)
            .expect("parsing validated the selector");
    }

    combined.condition(field.key, evaluation.root, dialect)
}

/// A number operand in a form each backend compares exactly.
fn number_operand(number: &Number, dialect: SqlDialect) -> SimpleExpr {
    match dialect {
        SqlDialect::SqliteText => match number.as_i64() {
            Some(integer) => Expr::val(integer).into(),
            None => Expr::val(number.as_f64().unwrap_or(f64::NAN)).into(),
        },
        SqlDialect::Postgres => Expr::cust_with_exprs(
            "CAST($1 AS NUMERIC)",
            [Expr::val(number.to_string()).into()],
        ),
    }
}

/// A data field equal to a JSON value, kinds never crossing.
fn json_equals(path: &FieldPath, value: &Value, dialect: SqlDialect) -> SimpleExpr {
    let target = path.target(dialect);
    match value {
        Value::Number(number) => target.number().eq(number_operand(number, dialect)),
        Value::String(text) => target.text().eq(text.clone()),
        Value::Bool(true) => target.is(JsonKind::True),
        Value::Bool(false) => target.is(JsonKind::False),
        Value::Null => target.is(JsonKind::Null),
        Value::Array(items) => {
            let length = target.array_length().eq(items.len() as i64);
            let elements: Vec<FieldPath> =
                (0..items.len()).map(|index| path.element(index)).collect();
            all(std::iter::once(length).chain(
                items
                    .iter()
                    .zip(&elements)
                    .map(|(item, element)| json_equals(element, item, dialect)),
            ))
        }
        Value::Object(_) => Expr::value(false),
    }
}

/// A value read from a record for one subject.
#[derive(Debug)]
enum Held {
    Missing,
    Text(String),
    Uuid(Uuid),
    Stamp(NaiveDateTime),
    Level(usize),
    Bytes(Vec<u8>),
    Boolean(bool),
    Integer(u32),
    /// A data field's value.
    Json(Value),
    /// A value column's serialized text.
    Serialized(String),
}

/// How a held value orders against an operand, `None` where they cannot compare.
fn compare(
    subject: &Subject,
    held: &Held,
    operand: &Operand,
    evaluation: Evaluation<'_>,
) -> Option<Ordering> {
    match (held, operand) {
        (Held::Text(address), Operand::Selector(selector)) => {
            let selected = selector.selector.matches(address, evaluation.root);
            Some(if selected {
                Ordering::Equal
            } else {
                Ordering::Less
            })
        }
        (Held::Text(text), Operand::Text(operand)) => Some(text.as_str().cmp(operand)),
        (Held::Uuid(id), Operand::Uuid(operand)) => Some(id.cmp(operand)),
        (Held::Stamp(stamp), Operand::Time(time)) => Some(stamp.cmp(time)),
        (Held::Stamp(stamp), Operand::Duration(duration)) if matches!(subject, Subject::Age(_)) => {
            // The age orders opposite to the timestamp, and comparing the timestamp keeps
            // the boundary the SQL rewrite has.
            Some((evaluation.now - *duration).cmp(stamp))
        }
        (Held::Level(position), Operand::Level(name)) => {
            Some(position.cmp(&level_position(name).expect("parsing admits known levels")))
        }
        (Held::Bytes(bytes), Operand::Bytes(operand)) => Some(bytes.cmp(operand)),
        (Held::Boolean(held), Operand::Boolean(operand)) => Some(held.cmp(operand)),
        (Held::Integer(held), Operand::Integer(operand)) => Some(held.cmp(operand)),
        (Held::Serialized(text), Operand::Json(value)) => Some(text.cmp(&value.to_string())),
        (Held::Json(held), Operand::Json(operand)) => json_compare(held, operand),
        _ => None,
    }
}

/// How two JSON values order, `None` across kinds and for unordered kinds that differ.
fn json_compare(held: &Value, operand: &Value) -> Option<Ordering> {
    match (held, operand) {
        (Value::Number(held), Value::Number(operand)) => number_compare(held, operand),
        (Value::String(held), Value::String(operand)) => Some(held.as_str().cmp(operand)),
        (Value::Bool(held), Value::Bool(operand)) => (held == operand).then_some(Ordering::Equal),
        (Value::Null, Value::Null) => Some(Ordering::Equal),
        (Value::Array(held), Value::Array(operand)) => (held.len() == operand.len()
            && held
                .iter()
                .zip(operand)
                .all(|(held, operand)| json_compare(held, operand) == Some(Ordering::Equal)))
        .then_some(Ordering::Equal),
        _ => None,
    }
}

/// How two JSON numbers order, exactly where both are integers or one is an integer
/// equal to a float as `f64`, the way SQLite and PostgreSQL's `NUMERIC` compare.
fn number_compare(left: &Number, right: &Number) -> Option<Ordering> {
    let integer = |number: &Number| {
        number
            .as_i64()
            .map(i128::from)
            .or_else(|| number.as_u64().map(i128::from))
    };
    match (integer(left), integer(right)) {
        (Some(left), Some(right)) => Some(left.cmp(&right)),
        (left_integer, right_integer) => {
            let ordering = left.as_f64()?.partial_cmp(&right.as_f64()?)?;
            if ordering != Ordering::Equal {
                return Some(ordering);
            }

            // Equal as `f64`, so the float is whole and the integer decides exactly.
            Some(match (left_integer, right_integer) {
                (Some(left), None) => left.cmp(&(right.as_f64()? as i128)),
                (None, Some(right)) => (left.as_f64()? as i128).cmp(&right),
                _ => Ordering::Equal,
            })
        }
    }
}

/// One record as a condition reads it: its wire fields, with each JSON column parsed at
/// most once however many conditions reach into it.
pub(crate) struct RecordView<'a> {
    fields: &'a HashMap<&'a str, &'a RawValue>,
    parsed: RefCell<HashMap<&'static str, Option<Value>>>,
}

impl<'a> RecordView<'a> {
    pub(crate) fn new(fields: &'a HashMap<&'a str, &'a RawValue>) -> Self {
        Self {
            fields,
            parsed: RefCell::default(),
        }
    }

    fn raw(&self, key: &str) -> Option<&'a RawValue> {
        self.fields
            .get(key)
            .copied()
            .filter(|raw| raw.get() != "null")
    }

    /// Read from a JSON column, parsing it on first use.
    fn json<T>(&self, column: &'static str, read: impl FnOnce(&Value) -> Option<T>) -> Option<T> {
        let mut parsed = self.parsed.borrow_mut();
        let value = parsed.entry(column).or_insert_with(|| {
            self.raw(column)
                .and_then(|raw| serde_json::from_str(raw.get()).ok())
        });
        value.as_ref().and_then(read)
    }

    fn column(&self, field: &FilterField) -> Held {
        let Some(raw) = self.raw(field.key) else {
            return Held::Missing;
        };
        let text = || serde_json::from_str::<String>(raw.get()).ok();
        let held = match field.family {
            FieldFamily::Uuid => text().and_then(|text| text.parse().ok()).map(Held::Uuid),
            FieldFamily::Timestamp => record_timestamp(text().as_deref()).map(Held::Stamp),
            FieldFamily::Level => text().as_deref().and_then(level_position).map(Held::Level),
            FieldFamily::Bytes => text().map(|text| Held::Bytes(latin1::encode(&text))),
            FieldFamily::Boolean => serde_json::from_str(raw.get()).ok().map(Held::Boolean),
            FieldFamily::JsonValue => serde_json::from_str::<Value>(raw.get())
                .ok()
                .map(|value| Held::Serialized(value.to_string())),
            FieldFamily::Json => serde_json::from_str(raw.get()).ok().map(Held::Json),
            FieldFamily::Address
            | FieldFamily::PlainAddress
            | FieldFamily::Text
            | FieldFamily::Email
            | FieldFamily::Values(_) => text().map(Held::Text),
        };
        held.unwrap_or(Held::Missing)
    }
}

mod plan;
pub(crate) use plan::ConditionPlan;
#[cfg(test)]
mod snapshots;
#[cfg(test)]
mod tests;

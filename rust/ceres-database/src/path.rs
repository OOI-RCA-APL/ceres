//! Paths into a record's JSON column and the SQL that reads the value one reaches.
//!
//! A path names object keys and array positions after its column: `data.depth`,
//! `data.samples[0]` or `data['odd key']`. The grammar is the subset both backends
//! answer with one extraction, so each path compiles to one canonical expression per
//! dialect and the in-memory matcher walks the same steps.

use ceres_entities::PathStep;
use sea_query::{Alias, Expr, ExprTrait, Func, SimpleExpr};
use serde_json::Value;

use crate::filter::SqlDialect;

/// A JSON column and the steps that reach a value inside it.
#[derive(Clone, Debug, PartialEq)]
pub struct FieldPath {
    pub column: &'static str,
    pub steps: Vec<PathStep>,
}

impl FieldPath {
    /// Parse the steps that follow a column name: `.depth`, `[0]` or `['odd key']`.
    pub(crate) fn parse(column: &'static str, text: &str) -> Result<Self, String> {
        Ok(Self {
            column,
            steps: PathStep::parse_all(text)?,
        })
    }

    /// The value the steps reach inside a column's value.
    pub fn walk<'a>(&self, column: &'a Value) -> Option<&'a Value> {
        PathStep::walk(&self.steps, column)
    }

    /// The path as it is written, plain keys after a dot and the rest quoted.
    pub fn text(&self) -> String {
        let mut text = self.column.to_string();
        PathStep::write_all(&self.steps, &mut text);
        text
    }

    /// The path to one element of the array this path reaches.
    pub(crate) fn element(&self, index: usize) -> Self {
        let mut steps = self.steps.clone();
        steps.push(PathStep::Index(index));
        Self {
            column: self.column,
            steps,
        }
    }

    /// The reached value as SQL in one dialect.
    pub(crate) fn target(&self, dialect: SqlDialect) -> JsonTarget<'_> {
        JsonTarget {
            path: self,
            dialect,
        }
    }
}

/// A kind of JSON value as the backends report it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum JsonKind {
    Number,
    Text,
    True,
    False,
    Null,
    Array,
}

/// The value a path reaches, as SQL in one dialect.
pub(crate) struct JsonTarget<'a> {
    path: &'a FieldPath,
    dialect: SqlDialect,
}

impl JsonTarget<'_> {
    fn column(&self) -> SimpleExpr {
        Expr::col(Alias::new(self.path.column)).into()
    }

    /// The SQLite path form, every key double-quoted so any key reads as a key.
    fn sqlite_path(&self) -> String {
        let mut path = String::from("$");
        for step in &self.path.steps {
            match step {
                PathStep::Key(key) => path.push_str(&format!(".\"{key}\"")),
                PathStep::Index(index) => path.push_str(&format!("[{index}]")),
            }
        }

        path
    }

    /// A PostgreSQL `json_extract_path` style call on the column and the first `length`
    /// steps. `Func::args` replaces earlier arguments, so the column goes in the same list.
    fn postgres_call(&self, function: &str, length: usize) -> SimpleExpr {
        let elements = self.path.steps[..length].iter().map(|step| {
            let element = match step {
                PathStep::Key(key) => key.clone(),
                PathStep::Index(index) => index.to_string(),
            };
            SimpleExpr::from(Expr::val(element))
        });
        Func::cust(Alias::new(function))
            .args(std::iter::once(self.column()).chain(elements))
            .into()
    }

    /// One PostgreSQL extraction, guarded where the steps are ambiguous.
    ///
    /// `json_extract_path` reads a digit element as an array position on an array and as
    /// a key on an object. A step that is a position must find an array and a key made of
    /// digits must find an object, as SQLite and the in-memory walk require.
    fn postgres_extraction(&self, function: &str) -> SimpleExpr {
        let steps = &self.path.steps;
        let extraction = self.postgres_call(function, steps.len());

        let guards: Vec<SimpleExpr> = steps
            .iter()
            .enumerate()
            .filter_map(|(position, step)| {
                let container = match step {
                    PathStep::Index(_) => "array",
                    PathStep::Key(key)
                        if key.chars().all(|character| character.is_ascii_digit()) =>
                    {
                        "object"
                    }
                    PathStep::Key(_) => return None,
                };
                let parent = self.postgres_call("json_extract_path", position);
                Some(
                    SimpleExpr::from(Func::cust(Alias::new("json_typeof")).arg(parent))
                        .eq(container),
                )
            })
            .collect();

        match guards
            .into_iter()
            .reduce(|combined, guard| combined.and(guard))
        {
            None => extraction,
            Some(guarded) => Expr::case(guarded, extraction).into(),
        }
    }

    /// The reached value's kind name, null when the path reaches nothing.
    pub(crate) fn kind(&self) -> SimpleExpr {
        match self.dialect {
            SqlDialect::SqliteText => Func::cust(Alias::new("json_type"))
                .arg(self.column())
                .arg(self.sqlite_path())
                .into(),
            SqlDialect::Postgres => Func::cust(Alias::new("json_typeof"))
                .arg(self.postgres_extraction("json_extract_path"))
                .into(),
        }
    }

    /// The reached value as SQL text or number, meaningful once its kind is known.
    fn raw(&self) -> SimpleExpr {
        match self.dialect {
            SqlDialect::SqliteText => Func::cust(Alias::new("json_extract"))
                .arg(self.column())
                .arg(self.sqlite_path())
                .into(),
            SqlDialect::Postgres => self.postgres_extraction("json_extract_path_text"),
        }
    }

    /// Whether the reached value is of one kind.
    pub(crate) fn is(&self, kind: JsonKind) -> SimpleExpr {
        match (self.dialect, kind) {
            (SqlDialect::SqliteText, JsonKind::Number) => self.kind().is_in(["integer", "real"]),
            (SqlDialect::SqliteText, JsonKind::Text) => self.kind().eq("text"),
            (SqlDialect::SqliteText, JsonKind::True) => self.kind().eq("true"),
            (SqlDialect::SqliteText, JsonKind::False) => self.kind().eq("false"),
            (SqlDialect::SqliteText, JsonKind::Null) => self.kind().eq("null"),
            (SqlDialect::SqliteText, JsonKind::Array) => self.kind().eq("array"),
            (SqlDialect::Postgres, JsonKind::Number) => self.kind().eq("number"),
            (SqlDialect::Postgres, JsonKind::Text) => self.kind().eq("string"),
            (SqlDialect::Postgres, JsonKind::True) => {
                self.kind().eq("boolean").and(self.raw().eq("true"))
            }
            (SqlDialect::Postgres, JsonKind::False) => {
                self.kind().eq("boolean").and(self.raw().eq("false"))
            }
            (SqlDialect::Postgres, JsonKind::Null) => self.kind().eq("null"),
            (SqlDialect::Postgres, JsonKind::Array) => self.kind().eq("array"),
        }
    }

    /// The reached number, null for any other kind.
    ///
    /// PostgreSQL reads it as `NUMERIC` so integers past 2^53 stay exact, as SQLite keeps
    /// them as integers.
    pub(crate) fn number(&self) -> SimpleExpr {
        let value = match self.dialect {
            SqlDialect::SqliteText => self.raw(),
            SqlDialect::Postgres => Expr::expr(self.raw()).cast_as(Alias::new("NUMERIC")),
        };
        Expr::case(self.is(JsonKind::Number), value).into()
    }

    /// The reached text, null for any other kind.
    pub(crate) fn text(&self) -> SimpleExpr {
        Expr::case(self.is(JsonKind::Text), self.raw()).into()
    }

    /// The reached text ordering by code point, as Rust and SQLite order it.
    pub(crate) fn ordered_text(&self) -> SimpleExpr {
        match self.dialect {
            SqlDialect::SqliteText => self.text(),
            SqlDialect::Postgres => Expr::cust_with_exprs("$1 COLLATE \"C\"", [self.text()]),
        }
    }

    /// The length of the reached array, null for any other kind.
    pub(crate) fn array_length(&self) -> SimpleExpr {
        let length: SimpleExpr = match self.dialect {
            SqlDialect::SqliteText => Func::cust(Alias::new("json_array_length"))
                .arg(self.column())
                .arg(self.sqlite_path())
                .into(),
            SqlDialect::Postgres => Func::cust(Alias::new("json_array_length"))
                .arg(self.postgres_extraction("json_extract_path"))
                .into(),
        };
        Expr::case(self.is(JsonKind::Array), length).into()
    }
}

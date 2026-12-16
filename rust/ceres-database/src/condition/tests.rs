//! Every condition answers alike four ways: the in-memory matcher and the SQL of SQLite,
//! Turso and PostgreSQL, bound and rendered inline. Fixed cases pin the expected answer
//! over a corpus of JSON edges, generated trees check agreement and round trips at
//! random, and refusals pin their messages.

use std::collections::BTreeSet;

use chrono::{SubsecRound, Utc};
use proptest::arbitrary::any;
use proptest::prelude::*;
use proptest::test_runner::{Config, TestRunner};
use serde_json::json;

use super::*;
use crate::aggregate::tests::{postgres, postgres_turn};
use crate::dynamic::Cell;
use crate::filter::RecordFilter;
use crate::migrations::{SilentReporter, all, migrate};
use crate::records::RecordTable;
use crate::store::{Parameter, RecordStore};

#[test]
fn subject_boundaries_respect_quoted_keys_and_array_positions() {
    for subject in [
        "data.reading_1.raw-value",
        "data[0].value",
        "data[12].value",
        "data['a ] > b']",
        r"data['a\' > b']",
        "data['a[b'][2]",
    ] {
        let expression = format!("{subject}>=10");
        assert_eq!(split_subject(&expression), (subject, ">=10"));
    }

    for suffix in ["'bad", r"\bad", " = 10"] {
        let expression = format!("data{suffix}");
        assert_eq!(split_subject(&expression), ("data", suffix));
    }
}

#[test]
fn scalar_text_preserves_numbers_and_booleans() {
    for value in [json!(-12.5), json!(true), json!(false)] {
        assert_eq!(scalar_text(&value), Some(value.to_string()));
    }
}

/// Particles covering every JSON kind and the shapes on which the backends' extractions
/// differ: digit keys, positions on objects, nested arrays, integers past 2^53, `10`
/// against `10.0`, keys holding dots, quotes or brackets, and text outside ASCII.
const PARTICLES: [(&str, &str, Option<&str>, &str); 12] = [
    (
        "@a",
        "reading",
        None,
        r#"{"depth": 10, "name": "north", "tags": ["a", "b"]}"#,
    ),
    (
        "@a",
        "reading",
        Some("one"),
        r#"{"depth": 2.5, "name": "North", "on": true}"#,
    ),
    (
        "@a.b",
        "reading",
        Some("one"),
        r#"{"depth": "10", "name": "south", "on": false}"#,
    ),
    (
        "@a.b",
        "status",
        Some("two"),
        r#"{"depth": null, "name": "nor'easter", "tags": {"0": "a"}}"#,
    ),
    (
        "@c",
        "status",
        None,
        r#"{"name": "zeta", "tags": ["b"], "position": {"x": -1, "y": 2}}"#,
    ),
    (
        "@c",
        "Reading",
        Some("one"),
        r#"{"depth": -3, "odd key": "here", "position": {"x": 4}}"#,
    ),
    (
        "@a",
        "reading",
        Some("two"),
        r#"{"depth": 100, "name": "", "on": null, "tags": []}"#,
    ),
    ("@a", "reading", None, r#"{"depth": [10], "name": "Éire"}"#),
    ("@c", "status", None, r#"{}"#),
    (
        "@a",
        "reading",
        Some("one"),
        r#"{"depth": 9007199254740993, "name": "ÉIRE"}"#,
    ),
    (
        "@a.b",
        "reading",
        None,
        r#"{"depth": 10.0, "a.b": 1, "q'k": 2, "[x]": 3}"#,
    ),
    (
        "@c",
        "reading",
        Some("two"),
        r#"{"tags": [["a"], "b"], "depth": 9007199254740992}"#,
    ),
];

/// Particle conditions with how many of [`PARTICLES`] each admits. Particle `i` is
/// `i + 1` hours old.
pub(super) const PARTICLE_CASES: &[(&str, usize)] = &[
    ("{data.depth: 10}", 2),
    ("{data.depth: '10'}", 1),
    ("{data.depth: {ne: 10}}", 8),
    ("{data.depth: {gt: 2}}", 6),
    ("{data.depth: {ge: 2.5}}", 6),
    ("{data.depth: {lt: 0}}", 1),
    ("{data.depth: {le: 10}}", 4),
    ("{data.depth: [10, -3, '10']}", 4),
    ("{data.depth: null}", 1),
    ("{data.depth: {exists: true}}", 10),
    ("{data.depth: {exists: false}}", 2),
    ("{data.depth: 9007199254740993}", 1),
    ("{data.depth: {gt: 9007199254740992}}", 1),
    ("{data.depth: 9007199254740992.0}", 1),
    ("{data.depth: {eq: []}}", 0),
    ("{data.depth: {ne: []}}", 10),
    ("{data.depth: {not: {ge: 0, lt: 50}}}", 9),
    ("{data.depth: {or: [{lt: 0}, {gt: 50}]}}", 4),
    ("{data.name: {gt: north}}", 4),
    ("{data.name: {lt: North}}", 1),
    ("{data.name: {contains: or}}", 3),
    ("{data.name: {starts-with: nor}}", 2),
    ("{data.name: {ends-with: th}}", 3),
    ("{data.name: {starts-with: ''}}", 8),
    ("{data.name: Éire}", 1),
    ("{data.name: {icontains: NOR}}", 3),
    ("{data.name: {ieq: éire}}", 0),
    ("{data.name: {ieq: ÉIRE}}", 2),
    ("{data.name: {ine: north}}", 6),
    ("{data.on: true}", 1),
    ("{data.on: false}", 1),
    ("{data.on: {ne: true}}", 2),
    ("{data.on: null}", 1),
    ("{\"data.tags[0]\": a}", 1),
    ("{\"data.tags[0]\": {exists: true}}", 3),
    ("{\"data.tags['0']\": a}", 1),
    ("{data.tags.0: a}", 1),
    ("{data.tags: a}", 0),
    ("{data.tags: [[a, b]]}", 1),
    ("{data.tags: [[[a], b]]}", 1),
    ("{data.tags: {ne: [[a, b]]}}", 4),
    ("{data.position.x: {gt: 0}}", 1),
    ("{data.position.y: {exists: false}}", 11),
    ("{\"data['odd key']\": here}", 1),
    ("{\"data['a.b']\": 1}", 1),
    ("{\"data['q\\\\'k']\": 2}", 1),
    ("{\"data['[x]']\": 3}", 1),
    ("{not: {data.depth: {exists: true}}}", 2),
    ("{or: [{data.on: true}, {type: status}]}", 4),
    ("{and: [{type: reading}, {data.depth: {gt: 5}}]}", 5),
    ("[{type: reading}, {address: '@a'}]", 5),
    ("{address: '@a'}", 5),
    ("{address: '@a:all'}", 8),
    ("{address: {ne: '@c'}}", 8),
    ("{address: ['@a.b', '@c']}", 7),
    ("{address: []}", 0),
    ("{not: {address: ['@a.b', '@c']}}", 5),
    ("{not: {age: {lt: 210m}}}", 9),
    ("{type: {ne: [status, Reading]}}", 8),
    ("{type: [status, Reading]}", 4),
    ("{type: {istarts-with: READ}}", 9),
    ("{type: {starts-with: read}}", 8),
    ("{connection: one}", 4),
    ("{connection: {exists: false}}", 5),
    ("{connection: {ne: one}}", 3),
    ("{not: {connection: one}}", 8),
    ("{age: {lt: 210m}}", 3),
    ("{age: {ge: 210m}}", 9),
    ("{after: 210m}", 3),
    ("{before: 210m}", 9),
    ("{timestamp.hour: {ge: 0}}", 12),
    ("data.depth > 2", 6),
    ("type = [status, Reading]", 4),
    ("data.on exists", 3),
    ("data.depth missing", 2),
    ("data.name starts-with nor", 2),
    ("\"data['odd key'] = here\"", 1),
];

const LOGS: [(&str, &str); 4] = [
    ("info", "Started"),
    ("warning", "Fault on line 2"),
    ("error", "FAULT"),
    ("debug", "ok"),
];

pub(super) const LOG_CASES: &[(&str, usize)] = &[
    ("{level: {ge: warning}}", 2),
    ("{level: {lt: info}}", 1),
    ("{level: [debug, error]}", 2),
    ("{level: {ne: info}}", 3),
    ("{content: {icontains: fault}}", 2),
    ("{content: {contains: Fault}}", 1),
    ("{content: {not: {iends-with: T}}}", 3),
];

const MESSAGES: [(&str, &str); 3] = [
    ("send", "PING"),
    ("receive", "pong ok"),
    ("receive", "PONG"),
];

pub(super) const MESSAGE_CASES: &[(&str, usize)] = &[
    ("{direction: receive}", 2),
    ("{data: {contains: ong}}", 1),
    ("{data: {starts-with: P}}", 2),
    ("{data: PONG}", 1),
    ("{data: {ne: PONG}}", 2),
];

/// One seeded store, its clock, and each table's rows in wire form.
struct Seeded {
    store: RecordStore,
    now: NaiveDateTime,
    particles: Vec<Value>,
    logs: Vec<Value>,
    messages: Vec<Value>,
}

impl Seeded {
    async fn new(store: RecordStore) -> Self {
        migrate(&store, all(), &mut SilentReporter).await.unwrap();
        for table in ["particles", "logs", "messages"] {
            store
                .execute_script(&format!("DELETE FROM {table}"))
                .await
                .unwrap();
        }

        let now = Utc::now().naive_utc().trunc_subsecs(6);
        let mut seeded = Self {
            store,
            now,
            particles: Vec::new(),
            logs: Vec::new(),
            messages: Vec::new(),
        };
        for (index, (address, kind, connection, data)) in PARTICLES.iter().enumerate() {
            let data: Value = serde_json::from_str(data).unwrap();
            let (id, timestamp) = seeded.identity(index);
            seeded
                .insert(
                    "particles",
                    &["id", "address", "timestamp", "type", "connection", "data"],
                    vec![
                        Parameter::Uuid(id),
                        Parameter::Text((*address).into()),
                        Parameter::Timestamp(timestamp),
                        Parameter::Text((*kind).into()),
                        connection.map_or(Parameter::Null, |name| Parameter::Text(name.into())),
                        Parameter::Json(data.clone()),
                    ],
                )
                .await;
            seeded.particles.push(json!({
                "id": id, "address": address, "timestamp": wire(timestamp), "type": kind,
                "connection": connection, "data": data,
            }));
        }

        for (index, (level, content)) in LOGS.iter().enumerate() {
            let (id, timestamp) = seeded.identity(index);
            seeded
                .insert(
                    "logs",
                    &["id", "address", "timestamp", "level", "content"],
                    vec![
                        Parameter::Uuid(id),
                        Parameter::Text("@a".into()),
                        Parameter::Timestamp(timestamp),
                        Parameter::Text((*level).into()),
                        Parameter::Text((*content).into()),
                    ],
                )
                .await;
            seeded.logs.push(json!({
                "id": id, "address": "@a", "timestamp": wire(timestamp), "level": level,
                "content": content,
            }));
        }

        for (index, (direction, data)) in MESSAGES.iter().enumerate() {
            let (id, timestamp) = seeded.identity(index);
            seeded
                .insert(
                    "messages",
                    &["id", "address", "timestamp", "direction", "data"],
                    vec![
                        Parameter::Uuid(id),
                        Parameter::Text("@a".into()),
                        Parameter::Timestamp(timestamp),
                        Parameter::Text((*direction).into()),
                        Parameter::Bytes(latin1::encode(data)),
                    ],
                )
                .await;
            seeded.messages.push(json!({
                "id": id, "address": "@a", "timestamp": wire(timestamp), "connection": null,
                "direction": direction, "data": data,
            }));
        }

        seeded
    }

    /// The ID and timestamp of row `index`, which is `index + 1` hours old.
    fn identity(&self, index: usize) -> (Uuid, NaiveDateTime) {
        (
            Uuid::from_u128(index as u128 + 1),
            self.now - Duration::hours(index as i64 + 1),
        )
    }

    async fn insert(&self, table: &str, columns: &[&str], parameters: Vec<Parameter>) {
        let placeholders: Vec<String> = (1..=columns.len())
            .map(|position| match self.store.dialect() {
                SqlDialect::SqliteText => "?".to_string(),
                SqlDialect::Postgres => format!("${position}"),
            })
            .collect();
        let sql = format!(
            "INSERT INTO {table} ({}) VALUES ({})",
            columns.join(", "),
            placeholders.join(", ")
        );
        self.store.execute_dynamic(&sql, parameters).await.unwrap();
    }

    fn rows(&self, table: RecordTable) -> &[Value] {
        match table {
            RecordTable::Particles => &self.particles,
            RecordTable::Logs => &self.logs,
            RecordTable::Messages => &self.messages,
            RecordTable::Alerts => &[],
        }
    }

    /// The IDs a condition admits, checked to agree between the matcher and the SQL,
    /// both read against the seeded clock.
    async fn admitted(&self, table: RecordTable, condition: &str) -> BTreeSet<Uuid> {
        let pairs = [("where".to_string(), condition.to_string())];
        let filter = RecordFilter::parse(table, &pairs)
            .unwrap_or_else(|refusal| panic!("{condition} refused: {refusal:?}"));

        let matched: BTreeSet<Uuid> = self
            .rows(table)
            .iter()
            .filter(|row| filter.matches(&row.to_string(), Some(self.now)).unwrap())
            .map(|row| row["id"].as_str().unwrap().parse().unwrap())
            .collect();

        let dialect = self.store.dialect();
        let clause = filter
            .where_sql(dialect, Some(self.now))
            .unwrap_or_else(|| "TRUE".to_string());
        let rows = self
            .store
            .fetch_dynamic(
                None,
                &format!("SELECT id FROM {} WHERE {clause}", table.name()),
                Vec::new(),
            )
            .await
            .unwrap_or_else(|error| panic!("{dialect:?} on {condition}: {error}\n{clause}"));
        let selected: BTreeSet<Uuid> = rows
            .iter()
            .map(|row| match &row[0].1 {
                Cell::Uuid(id) => *id,
                Cell::Text(text) => text.parse().unwrap(),
                other => panic!("unexpected ID {other:?}"),
            })
            .collect();
        assert_eq!(
            selected, matched,
            "{dialect:?} SQL against the matcher on {condition}\n{clause}"
        );
        matched
    }

    /// Check that the planned form of a condition admits what the condition does.
    async fn plan_agrees(&self, table: RecordTable, condition: &str) {
        let schema = table.schema();
        let parsed = Condition::parse_yaml(schema, condition)
            .unwrap_or_else(|refusal| panic!("{condition} refused: {refusal:?}"));
        let evaluation = Evaluation {
            now: self.now,
            root: None,
        };
        let planned = parsed.plan(evaluation).condition().to_json().to_string();
        assert_eq!(
            self.admitted(table, &planned).await,
            self.admitted(table, condition).await,
            "{condition} planned as {planned}"
        );
    }

    /// Check every fixed case, and that the bound statement counts what the inline one
    /// selected. The bound count reads the wall clock, which the cases' ages leave room
    /// for.
    async fn check_cases(&self) {
        let tables = [
            (RecordTable::Particles, PARTICLE_CASES),
            (RecordTable::Logs, LOG_CASES),
            (RecordTable::Messages, MESSAGE_CASES),
        ];
        for (table, cases) in tables {
            for (condition, expected) in cases {
                let admitted = self.admitted(table, condition).await;
                assert_eq!(admitted.len(), *expected, "{condition}");
                self.plan_agrees(table, condition).await;

                let pairs = [("where".to_string(), condition.to_string())];
                let filter = RecordFilter::parse(table, &pairs).unwrap();
                let counted = self.store.count_filter(&filter).await.unwrap();
                assert_eq!(counted, *expected as u64, "bound SQL on {condition}");
            }
        }
    }
}

/// A timestamp in the wire form records serialize it in.
fn wire(timestamp: NaiveDateTime) -> String {
    timestamp
        .and_utc()
        .format("%Y-%m-%dT%H:%M:%S%.6fZ")
        .to_string()
}

fn sqlite() -> (tempfile::TempDir, RecordStore) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("records.sqlite");
    let store =
        RecordStore::sqlite_writable(path.to_str().unwrap(), Vec::new(), Vec::new(), Vec::new())
            .unwrap();
    (directory, store)
}

fn turso() -> (tempfile::TempDir, RecordStore) {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("records.turso");
    let store = RecordStore::turso(
        path.to_str().unwrap(),
        false,
        Vec::new(),
        Vec::new(),
        Vec::new(),
    );
    (directory, store)
}

#[tokio::test]
async fn conditions_agree_on_sqlite() {
    let (_directory, store) = sqlite();
    Seeded::new(store).await.check_cases().await;
}

#[tokio::test]
async fn conditions_agree_on_turso() {
    let (_directory, store) = turso();
    Seeded::new(store).await.check_cases().await;
}

/// Run with `CERES_TEST_POSTGRES=<scratch database> cargo test -- --ignored`.
#[tokio::test]
#[ignore = "needs a scratch PostgreSQL database named by CERES_TEST_POSTGRES"]
async fn conditions_agree_on_postgres() {
    let _turn = postgres_turn().await;
    Seeded::new(postgres()).await.check_cases().await;
}

fn particles() -> Schema {
    RecordTable::Particles.schema()
}

fn parsed(text: &str) -> Condition {
    Condition::parse_yaml(particles(), text).unwrap_or_else(|refusal| panic!("{text}: {refusal:?}"))
}

#[test]
fn every_case_reads_back_from_its_json_form() {
    for (text, _) in PARTICLE_CASES {
        let condition = parsed(text);
        let again = Condition::parse(particles(), &condition.to_json()).unwrap();
        assert_eq!(again, condition, "{text} as {}", condition.to_json());
    }
}

#[test]
fn equal_forms_parse_to_one_tree() {
    let forms = [
        ("{data.depth: 10}", "{data.depth: {eq: 10}}"),
        ("{data.depth: 10}", "{data.depth: [10]}"),
        ("{data.depth: 10}", "data.depth = 10"),
        ("{data.depth: 10}", "data.depth == 10"),
        ("{data.depth: {gt: 10}}", "data.depth > 10"),
        ("{data.depth: {ne: 10}}", "data.depth != 10"),
        ("{data.alarm: {exists: false}}", "data.alarm missing"),
        ("{type: [a, b]}", "type = [a, b]"),
        ("{type: {icontains: a}}", "type icontains a"),
        (
            "{data.depth: {ge: 1, lt: 2}}",
            "{data.depth: {and: [{ge: 1}, {lt: 2}]}}",
        ),
        ("[{type: a}]", "{type: a}"),
    ];
    for (left, right) in forms {
        assert_eq!(parsed(left), parsed(right), "{left} against {right}");
    }
}

fn refusal(table: RecordTable, text: &str) -> String {
    match Condition::parse_yaml(table.schema(), text) {
        Err(Refusal::Invalid(message)) => message,
        other => panic!("{text} gave {other:?}"),
    }
}

#[test]
fn matcher_compares_native_values_without_text_coercion() {
    let evaluation = Evaluation {
        now: Utc::now().naive_utc(),
        root: None,
    };
    let subject = Subject::parse(particles(), "id").unwrap();
    for (held, operand) in [
        (Held::Uuid(Uuid::nil()), Operand::Uuid(Uuid::nil())),
        (Held::Boolean(true), Operand::Boolean(true)),
        (Held::Serialized("[1]".into()), Operand::Json(json!([1]))),
    ] {
        assert_eq!(
            compare(&subject, &held, &operand, evaluation),
            Some(Ordering::Equal)
        );
    }
}

#[test]
fn planner_merges_equalities_only_on_the_same_column() {
    let evaluation = Evaluation {
        now: Utc::now().naive_utc(),
        root: None,
    };
    let same = parsed("{or: [{type: a}, {type: [b, c]}]}");
    let mixed = parsed("{or: [{type: a}, {connection: b}]}");
    assert_eq!(
        same.plan(evaluation).condition(),
        parsed("{type: [a, b, c]}")
    );
    assert_eq!(mixed.plan(evaluation).condition(), mixed);
}

#[test]
fn rounded_float_sorts_before_the_next_integer() {
    let rounded = json!(9_007_199_254_740_992.0);
    let next = json!(9_007_199_254_740_993_u64);
    assert_eq!(json_compare(&rounded, &next), Some(Ordering::Less));
    assert_eq!(json_compare(&next, &rounded), Some(Ordering::Greater));
}

#[test]
fn text_equality_distinguishes_bytes_from_missing_values() {
    for (operation, equal) in [
        (TextOperation::Equal, true),
        (TextOperation::NotEqual, false),
    ] {
        let criterion = TextCriterion {
            operation,
            folded: false,
            pattern: "a".into(),
        };
        assert_eq!(criterion.holds(&Held::Bytes(vec![b'a'])), equal);
        assert_eq!(criterion.holds(&Held::Bytes(vec![b'b'])), !equal);
        assert_eq!(criterion.holds(&Held::Missing), !equal);
    }
}

#[test]
fn singleton_lists_compile_like_scalar_operands() {
    for operator in ["eq", "ne", "ine", "icontains"] {
        let list = json!({"type": {(operator): ["reading"]}});
        let scalar = json!({"type": {(operator): "reading"}});
        assert_eq!(
            Condition::parse(particles(), &list).unwrap(),
            Condition::parse(particles(), &scalar).unwrap(),
        );
    }
}

#[test]
fn folded_inequality_excludes_every_listed_value() {
    assert_eq!(
        parsed("{type: {ine: [a, b]}}"),
        parsed("{type: {and: [{ine: a}, {ine: b}]}}"),
    );
}

#[test]
fn refusals_say_what_is_wrong() {
    let particles = RecordTable::Particles;
    let cases = [
        (
            particles,
            "{type: [[reading]]}",
            "type compares single values, not lists inside lists",
        ),
        (
            particles,
            "{data.tags: [[[1, {name: a}]]]}",
            "an array to match holds no objects",
        ),
        (
            particles,
            "{data: 1}",
            "name a field inside data, such as data.value",
        ),
        (
            particles,
            "{address.x: 1}",
            "address has no fields inside it",
        ),
        (
            particles,
            "{data.depth: {lt: [1, 2]}}",
            "lt compares one value, not a list",
        ),
        (
            particles,
            "{data.depth: {gt: true}}",
            "gt compares a number or text",
        ),
        (
            particles,
            "{age: {lt: forever}}",
            "invalid duration \"forever\"",
        ),
        (
            particles,
            "{age: 1h}",
            "age does not take eq, only lt, le, gt, ge, exists",
        ),
        (
            particles,
            "{timestamp: {gt: someday}}",
            "invalid timestamp \"someday\"",
        ),
        (
            particles,
            "{timestamp.hour: {lt: 25}}",
            "timestamp.hour takes a whole number up to 24",
        ),
        (
            particles,
            "{data.x: {eq: {a: 1}}}",
            "compare data.x by the fields inside it, such as data.x.field",
        ),
        (
            particles,
            "{data.x: {}}",
            "data.x has an empty operator map, name one such as eq",
        ),
        (
            particles,
            "{\"data[x]\": 1}",
            "\"x\" is not an array position",
        ),
        (
            particles,
            "{data.x.age: 1}",
            "write data.x['age'] for a field named age, `.age` is reserved",
        ),
        (
            particles,
            "{and: {type: a}}",
            "and takes a list of conditions",
        ),
        (
            particles,
            "{data.x: {exists: 1}}",
            "exists takes true or false",
        ),
        (
            particles,
            "{data.x: {starts-with: 1}}",
            "starts-with takes text",
        ),
        (
            particles,
            "{address: '~'}",
            "invalid address selector \"~\", the engine's address is `@`",
        ),
        (
            particles,
            "data.x",
            "expected an operator after data.x in \"data.x\"",
        ),
        (
            particles,
            "data.x >",
            "\"data.x >\" is missing the value to compare with",
        ),
        (particles, "data.x exists 1", "exists takes no value"),
        (
            particles,
            "{after: soon}",
            "after: \"soon\" is neither a time nor a duration",
        ),
        (
            particles,
            "{type: {gt: a}}",
            "type does not take gt, only eq, ne, contains, starts-with, ends-with, ieq, ine, \
             icontains, istarts-with, iends-with, exists",
        ),
        (
            particles,
            "{data.x: {between: 1}}",
            "unknown operator \"between\", data.x takes eq, ne, lt, le, gt, ge, contains, \
             starts-with, ends-with, ieq, ine, icontains, istarts-with, iends-with, exists",
        ),
        (
            RecordTable::Logs,
            "{level: {ge: loud}}",
            "invalid level \"loud\"",
        ),
        (
            RecordTable::Messages,
            "{direction: sideways}",
            "invalid direction \"sideways\", one of send, receive",
        ),
        (
            RecordTable::Messages,
            "{data: {icontains: a}}",
            "data does not take icontains, only eq, ne, contains, starts-with, ends-with, exists",
        ),
    ];
    for (table, text, message) in cases {
        assert_eq!(refusal(table, text), message, "{text}");
    }

    assert!(refusal(particles, "{depth: 1}").starts_with("particles have no field \"depth\""));
}

/// One entry of the shared fixture file: every form a condition is written in, with the
/// canonical tree all of them parse to.
#[derive(serde::Deserialize)]
struct FixtureEntry {
    table: String,
    canonical: Value,
    values: Vec<Value>,
    #[serde(default)]
    texts: Vec<String>,
}

/// The fixture file Python and the console check too, so no front end reads a form
/// differently from this parser.
#[test]
fn every_fixture_form_parses_to_its_canonical_tree() {
    let entries: Vec<FixtureEntry> =
        yaml_serde::from_str(include_str!("../../fixtures/conditions.yaml")).unwrap();
    let mut mismatches = Vec::new();
    for entry in entries {
        let schema = RecordTable::parse(&entry.table).unwrap().schema();
        let canonical = Condition::parse(schema, &entry.canonical)
            .unwrap_or_else(|refusal| panic!("{} refused: {refusal:?}", entry.canonical));
        if canonical.to_json() != entry.canonical {
            mismatches.push(format!(
                "{} serializes as {}",
                entry.canonical,
                canonical.to_json()
            ));
        }

        let parsed_values = entry
            .values
            .iter()
            .map(|value| (value.to_string(), Condition::parse(schema, value)));
        let parsed_texts = entry
            .texts
            .iter()
            .map(|text| (text.clone(), Condition::parse_yaml(schema, text)));
        for (form, parsed) in parsed_values.chain(parsed_texts) {
            if parsed.as_ref() != Ok(&canonical) {
                mismatches.push(format!("{form} gives {parsed:?}, not {}", entry.canonical));
            }
        }
    }

    assert!(mismatches.is_empty(), "{}", mismatches.join("\n"));
}

#[test]
fn a_particle_class_resolves_in_python() {
    assert_eq!(
        Condition::parse_yaml(particles(), "{class: rca.Reading}"),
        Err(Refusal::Delegated)
    );
}

/// The age and timestamp edges, read against one fixed clock by the matcher and by SQL.
#[tokio::test]
async fn age_bounds_fall_on_the_same_side_everywhere() {
    let (_directory, store) = sqlite();
    let seeded = Seeded::new(store).await;
    // Particle 1 is exactly two hours old.
    let cases = [
        ("{age: {lt: 2h}}", 1),
        ("{age: {le: 2h}}", 2),
        ("{age: {gt: 2h}}", 10),
        ("{age: {ge: 2h}}", 11),
        ("{after: 2h}", 2),
        ("{before: 2h}", 10),
    ];
    for (condition, expected) in cases {
        let admitted = seeded.admitted(RecordTable::Particles, condition).await;
        assert_eq!(admitted.len(), expected, "{condition}");
    }
}

/// A column condition still reaches the index after compiling.
#[tokio::test]
async fn address_and_age_conditions_use_the_index() {
    let (_directory, store) = sqlite();
    let seeded = Seeded::new(store).await;
    let filter = RecordFilter::parse(
        RecordTable::Particles,
        &[(
            "where".to_string(),
            "{address: '@a', age: {lt: 1h}}".to_string(),
        )],
    )
    .unwrap();
    let clause = filter
        .where_sql(SqlDialect::SqliteText, Some(seeded.now))
        .unwrap();
    let plan = seeded
        .store
        .fetch_dynamic(
            None,
            &format!("EXPLAIN QUERY PLAN SELECT id FROM particles WHERE {clause}"),
            Vec::new(),
        )
        .await
        .unwrap();
    let detail = format!("{plan:?}");
    assert!(detail.contains("USING INDEX"), "{detail}");
}

/// A map holding one entry, since `json!` takes no variable as a key.
fn single(key: &str, value: Value) -> Value {
    Value::Object([(key.to_string(), value)].into_iter().collect())
}

/// A random condition tree over the corpus fields, as YAML would hold it.
fn condition_tree() -> impl Strategy<Value = Value> {
    let numbers = prop::sample::select(vec![
        json!(-3),
        json!(0),
        json!(2.5),
        json!(10),
        json!(10.0),
        json!(100),
        json!(9007199254740992_u64),
    ]);
    let texts = prop::sample::select(vec!["", "a", "b", "north", "NOR", "Éire", "10", "or"])
        .prop_map(Value::from);
    let scalars = prop_oneof![
        numbers.clone(),
        texts.clone(),
        Just(json!(true)),
        Just(json!(false)),
        Just(Value::Null),
    ];
    let ordered = prop_oneof![numbers, texts.clone()];
    let comparisons = prop::sample::select(vec!["lt", "le", "gt", "ge"]);
    let matches = prop::sample::select(vec![
        "contains",
        "starts-with",
        "ends-with",
        "ieq",
        "ine",
        "icontains",
        "istarts-with",
        "iends-with",
    ]);
    let paths = prop::sample::select(vec![
        "data.depth",
        "data.name",
        "data.on",
        "data.tags",
        "data.tags[0]",
        "data.position.x",
        "data.missing",
    ]);

    let criterion = prop_oneof![
        scalars.clone(),
        prop::collection::vec(scalars.clone(), 0..3).prop_map(Value::from),
        (prop::sample::select(vec!["eq", "ne"]), scalars.clone())
            .prop_map(|(name, value)| single(name, value)),
        (
            prop::sample::select(vec!["eq", "ne"]),
            prop::collection::vec(scalars, 0..3)
        )
            .prop_map(|(name, values)| single(name, Value::from(values))),
        (comparisons, ordered).prop_map(|(name, value)| single(name, value)),
        (matches, texts).prop_map(|(name, value)| single(name, value)),
        any::<bool>().prop_map(|held| json!({ "exists": held })),
        Just(json!([["a", "b"]])),
    ];
    let criterion = criterion.prop_recursive(2, 8, 3, |inner| {
        prop_oneof![
            inner
                .clone()
                .prop_map(|criterion| json!({ "not": criterion })),
            prop::collection::vec(inner, 1..3).prop_map(|criteria| json!({ "or": criteria })),
        ]
    });

    let records = prop_oneof![
        prop::sample::select(vec!["@a", "@a:all", "@c", "@a.b|@c"])
            .prop_map(|selector| json!({ "address": selector })),
        prop::sample::select(vec!["reading", "status", "Reading"])
            .prop_map(|kind| json!({ "type": { "istarts-with": kind } })),
        prop::sample::select(vec![
            json!("one"),
            json!({ "exists": false }),
            json!({ "ne": "two" })
        ])
        .prop_map(|criterion| json!({ "connection": criterion })),
        prop::sample::select(vec!["30m", "150m", "5h"])
            .prop_map(|span| json!({ "age": { "lt": span } })),
    ];
    let leaf = prop_oneof![
        (paths, criterion).prop_map(|(path, criterion)| single(path, criterion)),
        records,
    ];
    leaf.prop_recursive(3, 16, 3, |inner| {
        prop_oneof![
            inner
                .clone()
                .prop_map(|condition| json!({ "not": condition })),
            prop::collection::vec(inner.clone(), 0..3).prop_map(|parts| json!({ "and": parts })),
            prop::collection::vec(inner, 0..3).prop_map(|parts| json!({ "or": parts })),
        ]
    })
}

/// Run generated trees against one seeded store, blocking on it from the runner. The
/// store must be made inside `runtime`, whose context its pool needs.
fn generated_trees_agree(runtime: &tokio::runtime::Runtime, store: RecordStore) {
    let seeded = runtime.block_on(Seeded::new(store));
    let mut runner = TestRunner::new(Config {
        cases: 400,
        failure_persistence: None,
        ..Config::default()
    });
    runner
        .run(&condition_tree(), |tree| {
            let text = tree.to_string();
            let condition = Condition::parse(particles(), &tree)
                .map_err(|refusal| TestCaseError::fail(format!("{text} refused: {refusal:?}")))?;
            prop_assert_eq!(
                Condition::parse(particles(), &condition.to_json()).unwrap(),
                condition.clone(),
                "{} read back from {}",
                text,
                condition.to_json()
            );
            runtime.block_on(seeded.admitted(RecordTable::Particles, &text));
            runtime.block_on(seeded.plan_agrees(RecordTable::Particles, &text));
            Ok(())
        })
        .unwrap();
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn generated_trees_agree_on_sqlite() {
    let runtime = runtime();
    let _context = runtime.enter();
    let (_directory, store) = sqlite();
    generated_trees_agree(&runtime, store);
}

#[test]
fn generated_trees_agree_on_turso() {
    let runtime = runtime();
    let _context = runtime.enter();
    let (_directory, store) = turso();
    generated_trees_agree(&runtime, store);
}

#[test]
#[ignore = "needs a scratch PostgreSQL database named by CERES_TEST_POSTGRES"]
fn generated_trees_agree_on_postgres() {
    let runtime = runtime();
    let _turn = runtime.block_on(postgres_turn());
    let _context = runtime.enter();
    generated_trees_agree(&runtime, postgres());
}

/// Arbitrary JSON, nested a few levels, for the parser to refuse or accept but never
/// panic on.
fn any_json() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        any::<f64>()
            .prop_filter("finite", |number| number.is_finite())
            .prop_map(Value::from),
        ".{0,12}".prop_map(Value::from),
        prop::sample::select(vec![
            "data.x",
            "data",
            "age",
            "address",
            "type",
            "timestamp.hour",
            "and",
            "or",
            "not",
            "after",
            "data['a",
            "data[1",
            "eq",
            "ieq",
            "exists",
            "@a:all",
            "1h",
        ])
        .prop_map(Value::from),
    ];
    leaf.prop_recursive(4, 32, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::from),
            prop::collection::btree_map(
                prop::sample::select(vec![
                    "data.x",
                    "data.y[0]",
                    "age",
                    "address",
                    "type",
                    "and",
                    "or",
                    "not",
                    "eq",
                    "ne",
                    "gt",
                    "contains",
                    "ieq",
                    "exists",
                    "after",
                    "before",
                    "bogus",
                ])
                .prop_map(String::from),
                inner,
                0..4,
            )
            .prop_map(|entries| Value::Object(entries.into_iter().collect())),
        ]
    })
}

proptest! {
    // A failure found under a deliberately broken build is no case to replay.
    #![proptest_config(Config { failure_persistence: None, ..Config::default() })]

    #[test]
    fn any_json_parses_without_panicking(value in any_json()) {
        if let Ok(condition) = Condition::parse(particles(), &value) {
            let again = Condition::parse(particles(), &condition.to_json());
            prop_assert_eq!(again, Ok(condition));
        }
    }

    #[test]
    fn any_text_parses_without_panicking(text in ".{0,40}") {
        let _ = Condition::parse_text(particles(), &text);
        let _ = Condition::parse_yaml(particles(), &text);
    }
}

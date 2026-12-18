//! The SQL every fixed case compiles to, one document per dialect on a fixed clock.
//! A change to SQL generation shows as a diff of these snapshots, reviewed with
//! `cargo insta review`, with no database involved.

use std::fmt::Write;

use chrono::NaiveDate;

use super::tests::{LOG_CASES, MESSAGE_CASES, PARTICLE_CASES};
use crate::entities::EntityTable;
use crate::filter::{EntityFilter, RecordFilter, SqlDialect};
use crate::records::RecordTable;

/// Every fixed case with the `WHERE` clause it compiles to.
fn compiled(dialect: SqlDialect) -> String {
    let now = NaiveDate::from_ymd_opt(2026, 1, 1)
        .and_then(|day| day.and_hms_opt(12, 0, 0))
        .expect("a valid moment");
    let tables = [
        (RecordTable::Particles, PARTICLE_CASES),
        (RecordTable::Logs, LOG_CASES),
        (RecordTable::Messages, MESSAGE_CASES),
    ];

    let mut document = String::new();
    for (table, cases) in tables {
        for (condition, _) in cases {
            let pairs = [("where".to_string(), condition.to_string())];
            let filter = RecordFilter::parse(table, &pairs)
                .unwrap_or_else(|refusal| panic!("{condition} refused: {refusal:?}"));
            let sql = filter.where_sql(dialect, Some(now)).unwrap_or_default();
            writeln!(document, "{} {condition}\n    {sql}\n", table.name())
                .expect("writing to a string");
        }
    }

    for condition in ["{value: 5}", "{internal: false}"] {
        let pairs = [("where".into(), condition.into())];
        let filter = EntityFilter::parse(EntityTable::Variables, &pairs).unwrap();
        let sql = filter.where_sql(dialect, Some(now)).unwrap();
        writeln!(document, "variables {condition}\n    {sql}\n").unwrap();
    }

    document
}

#[test]
fn sqlite_compiles_every_case_to_this_sql() {
    insta::assert_snapshot!(compiled(SqlDialect::SqliteText));
}

#[test]
fn postgres_compiles_every_case_to_this_sql() {
    insta::assert_snapshot!(compiled(SqlDialect::Postgres));
}

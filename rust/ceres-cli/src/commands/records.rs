//! Native record dumps.
//!
//! A record command runs entirely natively when the shared rules in
//! [`dump`](super::dump) admit it. The filter parses into the native subset, the
//! database opens through the native store, and the output renders in one pass so the
//! interpreter never starts. This module holds only what a record means, its filter,
//! its rows, and its renderers.

use std::fs::File;
use std::path::Path;

use ceres_database::{Conflict, Credentials, Filter, LoadFormat, RecordStore, RecordTable};
use ceres_entities::{RecordCount, RecordCountBucket, Records};

use crate::commands::dump::{Batches, DumpFormat, Dumpable, Invocation, StoreResult};
use crate::commands::exports::LoadedSpans;
use crate::commands::surface::Table;
use crate::error::Result;

impl Dumpable for RecordTable {
    fn surface(self) -> Table {
        Table::Record(self)
    }

    fn serves(self, _invocation: &Invocation, _credentials: Option<Credentials>) -> bool {
        true
    }

    fn follow(
        self,
        invocation: &Invocation,
        format: DumpFormat,
        colored: bool,
        config: Option<&Path>,
    ) -> Result<()> {
        crate::commands::follow::run(self, invocation, format, colored, config)
    }

    fn build(
        self,
        pairs: &[(String, String)],
        _credentials: Option<Credentials>,
    ) -> std::result::Result<Records, String> {
        ceres_database::build(self, pairs)
    }

    fn batches(
        self,
        file: std::io::BufReader<File>,
        format: LoadFormat,
        _credentials: Option<Credentials>,
    ) -> Option<Batches<Records>> {
        ceres_database::batches(self, file, format)
            .map(|batches| Box::new(batches) as Batches<Records>)
    }

    fn cover(batch: &Records, spans: &mut LoadedSpans) {
        spans.cover(batch);
    }

    async fn count(store: &RecordStore, filter: &Filter<Self>) -> StoreResult<u64> {
        store.count_filter(filter).await
    }

    async fn count_by(
        store: &RecordStore,
        filter: &Filter<Self>,
        pairs: &[(String, String)],
        bucket: RecordCountBucket,
    ) -> StoreResult<Vec<RecordCount>> {
        store.count_by(filter, pairs, bucket).await
    }

    async fn any(store: &RecordStore, filter: &Filter<Self>) -> StoreResult<bool> {
        store.any_filter(filter).await
    }

    async fn delete(store: &RecordStore, filter: &Filter<Self>) -> StoreResult<u64> {
        store.delete_filter(filter).await
    }

    async fn delete_returning(store: &RecordStore, filter: &Filter<Self>) -> StoreResult<Records> {
        store.delete_filter_returning(filter).await
    }

    async fn update(
        store: &RecordStore,
        filter: &Filter<Self>,
        set: &str,
        _credentials: Option<Credentials>,
    ) -> StoreResult<u64> {
        store.update_filter(filter, set).await
    }

    async fn update_returning(
        store: &RecordStore,
        filter: &Filter<Self>,
        set: &str,
        _credentials: Option<Credentials>,
    ) -> StoreResult<Records> {
        store.update_filter_returning(filter, set).await
    }

    async fn load(
        store: &RecordStore,
        batches: impl Iterator<Item = std::result::Result<Records, String>> + Send,
        conflict: Conflict,
    ) -> StoreResult<usize> {
        store.load_records(batches, conflict).await
    }

    async fn stream(
        store: &RecordStore,
        filter: &Filter<Self>,
        sink: &mut (dyn FnMut(Records) -> StoreResult<()> + Send),
    ) -> StoreResult<()> {
        store.stream_filter(filter, &mut |batch| sink(batch)).await
    }
}

#[cfg(test)]
mod tests {
    use ceres_database::RecordFilter;

    use super::*;
    use crate::cli::{ExportConflict, ExportRangeMode};
    use crate::commands::dump::Verb;
    use crate::commands::exports::LoadExport;

    /// Parse one invocation the way the binary does.
    fn read(table: RecordTable, arguments: &[&str]) -> Invocation {
        let table = Table::Record(table);
        let matches = table
            .command()
            .try_get_matches_from(std::iter::once(table.plural()).chain(arguments.iter().copied()))
            .expect("the arguments parse");
        let (verb, matches) = matches.subcommand().expect("a verb was named");
        Invocation::read(table, Verb::parse(verb).expect("a declared verb"), matches)
    }

    #[test]
    fn a_filter_reads_as_the_wire_pairs_the_compiler_takes() {
        let invocation = read(
            RecordTable::Messages,
            &[
                "select",
                "--where",
                "address = @sensor.temp",
                "--after=2h",
                "--order",
                "timestamp:desc",
            ],
        );

        assert_eq!(
            invocation.pairs,
            vec![
                ("where".to_string(), "address = @sensor.temp".to_string()),
                ("after".to_string(), "2h".to_string()),
                ("order".to_string(), "timestamp:desc".to_string()),
            ]
        );
        assert!(RecordFilter::parse(RecordTable::Messages, &invocation.pairs).is_ok());
    }

    #[test]
    fn an_unknown_key_is_an_argument_error_rather_than_a_filter_one() {
        // The surface is what refuses a key nobody declared so it never reaches the
        // compiler and the reader is told which flag was wrong rather than being handed
        // a validation dump.
        let table = Table::Record(RecordTable::Messages);
        let refused = table
            .command()
            .try_get_matches_from(["messages", "select", "--nope", "x"])
            .unwrap_err();

        assert_eq!(refused.kind(), clap::error::ErrorKind::UnknownArgument);
    }

    #[test]
    fn only_a_record_load_takes_export() {
        assert_eq!(
            read(RecordTable::Alerts, &["load", "rows.jsonl"]).export,
            None
        );
        assert_eq!(
            read(RecordTable::Alerts, &["load", "rows.jsonl", "--export"]).export,
            Some(LoadExport::default())
        );

        let users = Table::Entity(ceres_database::EntityTable::Users);
        let refused = users
            .command()
            .try_get_matches_from(["users", "load", "rows.jsonl", "--export"])
            .unwrap_err();
        assert_eq!(refused.kind(), clap::error::ErrorKind::UnknownArgument);
    }

    #[test]
    fn a_load_reads_its_export_modes() {
        let load = [
            "load",
            "rows.jsonl",
            "--export",
            "--on-export-conflict",
            "skip",
        ];
        let modes = [&load[..], &["--export-range-mode", "exact"]].concat();
        assert_eq!(
            read(RecordTable::Alerts, &modes).export,
            Some(LoadExport {
                on_conflict: Some(ExportConflict::Skip),
                range_mode: Some(ExportRangeMode::Exact),
            })
        );
    }

    #[test]
    fn an_export_mode_needs_export() {
        let refused = Table::Record(RecordTable::Alerts)
            .command()
            .try_get_matches_from([
                "alerts",
                "load",
                "rows.jsonl",
                "--on-export-conflict",
                "skip",
            ])
            .unwrap_err();
        assert_eq!(
            refused.kind(),
            clap::error::ErrorKind::MissingRequiredArgument
        );
    }

    #[test]
    fn repeated_conditions_keep_each_value() {
        let invocation = read(
            RecordTable::Messages,
            &[
                "select",
                "--where",
                "address = @a",
                "--where",
                "direction = receive",
            ],
        );

        assert_eq!(
            invocation.pairs,
            vec![
                ("where".to_string(), "address = @a".to_string()),
                ("where".to_string(), "direction = receive".to_string()),
            ]
        );
        assert!(RecordFilter::parse(RecordTable::Messages, &invocation.pairs).is_ok());
    }

    #[test]
    fn a_projection_merges_its_positional_and_flagged_halves() {
        // A repeated alias takes the last field, one field may fill two columns, and an
        // alias splits from its field at the last colon.
        let invocation = read(
            RecordTable::Messages,
            &[
                "select",
                "first:id,timestamp",
                "--field",
                "first:address",
                "--field",
                "time:utc:timestamp",
            ],
        );

        assert_eq!(
            invocation.projection,
            vec![
                ("address".to_string(), "first".to_string()),
                ("timestamp".to_string(), "timestamp".to_string()),
                ("timestamp".to_string(), "time:utc".to_string()),
            ]
        );
    }

    #[test]
    fn a_csv_dump_carries_its_header_unless_it_is_turned_off() {
        assert!(read(RecordTable::Messages, &["select"]).header);
        assert!(!read(RecordTable::Messages, &["select", "--no-header"]).header);
        // The two spellings override each other so the last one written wins.
        assert!(
            read(
                RecordTable::Messages,
                &["select", "--no-header", "--header"]
            )
            .header
        );
    }

    #[test]
    fn a_filtered_write_asks_unless_it_was_told_not_to() {
        // Nothing about the environment turns the question off. A script that would have
        // been stopped by the prompt has to keep being stopped by it because the
        // alternative is a filter matching more than its author meant and the rows going
        // away with nobody watching.
        assert!(read(RecordTable::Messages, &["delete"]).confirm);
        assert!(read(RecordTable::Messages, &["update", "--set", "{}"]).confirm);
        assert!(!read(RecordTable::Messages, &["delete", "--no-confirm"]).confirm);
        // The short spelling is the one that gets typed at a terminal.
        assert!(!read(RecordTable::Messages, &["delete", "-y"]).confirm);
        // The two spellings override each other so the last one written wins.
        assert!(
            read(
                RecordTable::Messages,
                &["delete", "--no-confirm", "--confirm"]
            )
            .confirm
        );
    }

    #[test]
    fn an_unattended_write_is_refused_rather_than_assumed() {
        // Tests do not run at a terminal, which is the case this is about. Asking with
        // nobody there cannot be read as a yes.
        let refused = crate::commands::dump::confirmed(Verb::Delete, 400, "messages")
            .expect_err("there is no terminal to answer at");

        assert!(refused.contains("400 messages"), "{refused}");
        assert!(refused.contains("--no-confirm"), "{refused}");

        // A verb with no prompt is unaffected, whatever the terminal is doing.
        assert_eq!(
            crate::commands::dump::confirmed(Verb::Select, 400, "messages"),
            Ok(true)
        );
    }

    #[test]
    fn the_destination_decides_the_shape_when_no_format_is_named() {
        // Nobody is reading, which a pipe or a redirect looks like.
        let shape = |arguments: &[&str]| read(RecordTable::Messages, arguments).dump_format();

        assert_eq!(shape(&["select", "--output", "rows.csv"]), DumpFormat::Csv);
        assert_eq!(
            shape(&["select", "--output", "rows.json"]),
            DumpFormat::Json
        );
        // A named format wins over the suffix, which is the point of naming one.
        assert_eq!(
            shape(&["select", "--output", "rows.csv", "--format", "json"]),
            DumpFormat::Json
        );
    }
}

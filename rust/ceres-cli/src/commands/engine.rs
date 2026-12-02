//! Commands that operate a running engine over its CLI server.

use std::collections::BTreeMap;

use ceres_config::ByteSize;
use serde::Deserialize;

use crate::cli::EngineFormat;
use crate::client::Client;
use crate::error::{Result, fail, failure};
use crate::output::{Output, Table, strbool};
use crate::project::Project;
use crate::selector::Selector;

/// A component status, reported by the engine or read from the database.
#[derive(Debug, Deserialize)]
pub(crate) struct Status {
    pub(crate) address: String,
    pub(crate) running: bool,
    #[serde(default)]
    pub(crate) enabled: Option<bool>,
}

/// The engine's current state, as `GET /api/engine` answers it.
#[derive(Debug, Deserialize)]
pub(crate) struct EngineSnapshot {
    #[serde(default)]
    version: String,
    #[serde(default)]
    python: String,
    #[serde(default)]
    started: Option<String>,
    #[serde(default)]
    metrics: Option<EngineMetrics>,
    backlog: Option<EngineBacklog>,
}

/// The CPU and memory a process or a whole machine uses.
#[derive(Debug, Deserialize)]
struct EngineUsage {
    cpu: f64,
    memory: u64,
}

/// The space on one disk the engine uses.
#[derive(Debug, Deserialize)]
struct EngineDisk {
    mount_point: String,
    used: u64,
    total: u64,
}

/// One database table's size and estimated row count.
#[derive(Debug, Deserialize)]
struct EngineTable {
    name: String,
    bytes: u64,
    rows: Option<u64>,
}

/// One measurement of every resource the engine uses.
#[derive(Debug, Deserialize)]
struct EngineMetrics {
    timestamp: String,
    process: EngineUsage,
    system: EngineUsage,
    memory_total: u64,
    database_size: u64,
    database_server: Option<EngineUsage>,
    disks: Vec<EngineDisk>,
    #[serde(default)]
    tables: Vec<EngineTable>,
}

/// The average and maximum of one reading over a stored period.
#[derive(Debug, Deserialize)]
struct EngineSpread {
    average: f64,
    maximum: f64,
}

/// The metrics of one stored period.
#[derive(Debug, Deserialize)]
struct EngineMetricsSummary {
    timestamp: String,
    process_cpu: EngineSpread,
    process_memory: EngineSpread,
    system_cpu: EngineSpread,
    system_memory: EngineSpread,
    database_size: u64,
}

/// The engine's metrics over a range, as `GET /api/engine/metrics` answers it.
#[derive(Debug, Deserialize)]
struct EngineMetricsHistory {
    live: Vec<EngineMetrics>,
    stored: Vec<EngineMetricsSummary>,
}

impl EngineMetrics {
    fn resources_table(&self) -> Table {
        let mut table = Table::new(Some("Resources"));
        table.column("Resource").column("CPU").column("Memory");
        table.row([
            "Engine".to_string(),
            percent(self.process.cpu),
            memory(self.process.memory),
        ]);
        if let Some(server) = &self.database_server {
            table.row([
                "Database Server".to_string(),
                percent(server.cpu),
                memory(server.memory),
            ]);
        }

        table.row([
            "System".to_string(),
            percent(self.system.cpu),
            format!(
                "{} of {}",
                memory(self.system.memory),
                memory(self.memory_total)
            ),
        ]);
        table
    }

    fn disks_table(&self) -> Table {
        let mut table = Table::new(Some("Disks"));
        table
            .column("Mount Point")
            .column("Used")
            .column("Total")
            .column("Full");
        for disk in &self.disks {
            table.row([
                disk.mount_point.clone(),
                memory(disk.used),
                memory(disk.total),
                percent(100.0 * disk.used as f64 / disk.total.max(1) as f64),
            ]);
        }

        table
    }
}

impl EngineMetricsHistory {
    /// One row per stored period, then the newest live measurement of each later minute.
    fn table(&self) -> Table {
        let mut table = Table::new(Some("Metrics"));
        table
            .column("Time")
            .column("Engine CPU")
            .column("Engine Memory")
            .column("System CPU")
            .column("System Memory")
            .column("Database");
        for summary in &self.stored {
            table.row([
                moment(&summary.timestamp),
                spread(
                    summary.process_cpu.average,
                    summary.process_cpu.maximum,
                    percent,
                ),
                spread(
                    summary.process_memory.average,
                    summary.process_memory.maximum,
                    |value| memory(value as u64),
                ),
                spread(
                    summary.system_cpu.average,
                    summary.system_cpu.maximum,
                    percent,
                ),
                spread(
                    summary.system_memory.average,
                    summary.system_memory.maximum,
                    |value| memory(value as u64),
                ),
                memory(summary.database_size),
            ]);
        }

        // Live measurements come every few seconds, so a minute keeps its newest.
        let minute = |metrics: &EngineMetrics| metrics.timestamp.get(..16).map(str::to_string);
        let mut live = self.live.iter().peekable();
        while let Some(metrics) = live.next() {
            if live
                .peek()
                .is_some_and(|next| minute(next) == minute(metrics))
            {
                continue;
            }

            table.row([
                moment(&metrics.timestamp),
                percent(metrics.process.cpu),
                memory(metrics.process.memory),
                percent(metrics.system.cpu),
                memory(metrics.system.memory),
                memory(metrics.database_size),
            ]);
        }

        table
    }
}

/// An ISO 8601 time to the second, as `2026-12-01 10:29:59 UTC`.
fn moment(timestamp: &str) -> String {
    let seconds = timestamp.get(..19).unwrap_or(timestamp);
    format!("{} UTC", seconds.replacen('T', " ", 1))
}

fn percent(value: f64) -> String {
    format!("{value:.1}%")
}

fn memory(bytes: u64) -> String {
    ByteSize::new(bytes).to_string()
}

/// An average and maximum, as `average (maximum)`.
fn spread(average: f64, maximum: f64, show: impl Fn(f64) -> String) -> String {
    format!("{} ({})", show(average), show(maximum))
}

/// Records the database refused that the engine still holds.
#[derive(Debug, Deserialize)]
struct EngineBacklog {
    records: u64,
    memory_bytes: u64,
    spool_bytes: u64,
    #[serde(default)]
    dropped: BTreeMap<String, u64>,
    #[serde(default)]
    corrupt: u64,
    #[serde(default)]
    unreadable: u64,
}

impl EngineBacklog {
    /// Whether the backlog holds records or lost any, the only states worth a table.
    fn is_notable(&self) -> bool {
        self.records > 0 || !self.dropped.is_empty() || self.corrupt > 0 || self.unreadable > 0
    }

    fn table(&self) -> Table {
        let dropped = if self.dropped.is_empty() {
            "0".to_string()
        } else {
            self.dropped
                .iter()
                .map(|(name, count)| format!("{name} {count}"))
                .collect::<Vec<_>>()
                .join(", ")
        };
        let mut table = Table::new(Some("Write Backlog"));
        table
            .column("Records")
            .column("Memory")
            .column("Spool")
            .column("Dropped")
            .column("Skipped Lines")
            .column("Skipped Files");
        table.row([
            self.records.to_string(),
            ByteSize::new(self.memory_bytes).to_string(),
            ByteSize::new(self.spool_bytes).to_string(),
            dropped,
            self.corrupt.to_string(),
            self.unreadable.to_string(),
        ]);
        table
    }
}

/// Parse and join raw address arguments into a single selector.
pub fn parse_selectors(addresses: &[String]) -> Result<Selector> {
    let selectors = addresses
        .iter()
        .map(|address| Selector::parse(address))
        .collect::<Result<Vec<_>>>()?;

    Ok(Selector::join(&selectors))
}

/// An engine operation on the components matching a selector.
#[derive(Debug, Clone, Copy)]
pub enum Operation {
    Start,
    Stop,
    Enable,
    Disable,
    Up,
    Down,
}

impl Operation {
    fn path(&self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Stop => "stop",
            Self::Enable => "enable",
            Self::Disable => "disable",
            Self::Up => "up",
            Self::Down => "down",
        }
    }
}

/// Run an engine operation against the components matching `addresses` and print the result.
pub fn operate(
    project: &Project,
    output: &Output,
    operation: Operation,
    addresses: &[String],
) -> Result<()> {
    let selector = parse_selectors(addresses)?;
    let client = Client::connect(project)?;

    assert_matches(&client, &selector)?;

    let body = serde_json::json!({ "address": selector.text() });
    let result = client.post(operation.path(), &[], Some(&body))?;
    output.put(result);
    Ok(())
}

/// Fail with a quoting hint when a selector matches no components.
///
/// Shell glob expansion can silently rewrite selectors (for example `sensor.*` matching a
/// file named `sensor.yaml`), surfacing as a selector that matches nothing.
fn assert_matches(client: &Client, selector: &Selector) -> Result<()> {
    let statuses = get_statuses(client, selector)?;
    if statuses.is_empty() {
        fail!(
            "No components match '{}'. If your shell expanded a wildcard, quote the selector.",
            selector.text()
        );
    }

    Ok(())
}

/// Query the statuses of the components matching a selector.
fn get_statuses(client: &Client, selector: &Selector) -> Result<Vec<Status>> {
    let body = client.get("statuses", &[("address", selector.text())])?;
    serde_json::from_str(&body)
        .map_err(|error| failure!("Received an invalid status response. {error}"))
}

/// Query the running engine's state.
fn get_snapshot(client: &Client) -> Result<EngineSnapshot> {
    let body = client.get("engine", &[])?;
    serde_json::from_str(&body)
        .map_err(|error| failure!("Received an invalid engine response. {error}"))
}

/// Show the running engine's version, resources, disks and write backlog.
pub fn show(output: &Output, client: &Client, format: EngineFormat) -> Result<()> {
    let body = client.get("engine", &[])?;
    if format == EngineFormat::Json {
        output.put(body);
        return Ok(());
    }

    let snapshot: EngineSnapshot = serde_json::from_str(&body)
        .map_err(|error| failure!("Received an invalid engine response. {error}"))?;
    let mut table = Table::new(Some("Engine"));
    table.column("Ceres").column("Python").column("Started");
    table.row([
        snapshot.version.clone(),
        snapshot.python.clone(),
        snapshot
            .started
            .as_deref()
            .map_or_else(|| "(Starting)".to_string(), moment),
    ]);
    output.write_table(&table);
    if let Some(metrics) = &snapshot.metrics {
        output.write_table(&metrics.resources_table());
        output.write_table(&metrics.disks_table());
        let mut database = Table::new(Some("Database"));
        database.column("Table").column("Size").column("Rows");
        database.row([
            "(Whole Database)".to_string(),
            memory(metrics.database_size),
            String::new(),
        ]);
        for table in &metrics.tables {
            database.row([
                table.name.clone(),
                memory(table.bytes),
                table
                    .rows
                    .map_or_else(String::new, |rows| format!("~{rows}")),
            ]);
        }

        output.write_table(&database);
    }

    if let Some(backlog) = snapshot
        .backlog
        .as_ref()
        .filter(|backlog| backlog.is_notable())
    {
        output.write_table(&backlog.table());
    }

    Ok(())
}

/// Show the running engine's metrics between `after` and `before`.
pub fn metrics(
    output: &Output,
    client: &Client,
    after: Option<&str>,
    before: Option<&str>,
    format: EngineFormat,
) -> Result<()> {
    let query: Vec<(&str, &str)> = [("after", after), ("before", before)]
        .into_iter()
        .filter_map(|(key, value)| value.map(|value| (key, value)))
        .collect();
    let body = client.get("engine/metrics", &query)?;
    if format == EngineFormat::Json {
        output.put(body);
        return Ok(());
    }

    let history: EngineMetricsHistory = serde_json::from_str(&body)
        .map_err(|error| failure!("Received an invalid metrics response. {error}"))?;
    output.write_table(&history.table());
    Ok(())
}

/// Show engine and component statuses for a running engine.
pub fn status(
    project: &Project,
    output: &Output,
    client: &Client,
    addresses: &[String],
) -> Result<()> {
    let selector = parse_selectors(addresses)?;
    let statuses = get_statuses(client, &selector)?;
    let snapshot = get_snapshot(client)?;
    write_status(project, output, Some(&snapshot), &statuses)
}

/// Render the engine and component status tables, `engine` being `None` when it is stopped.
pub(crate) fn write_status(
    project: &Project,
    output: &Output,
    engine: Option<&EngineSnapshot>,
    statuses: &[Status],
) -> Result<()> {
    let meta = project.load_meta()?;

    let mut table = Table::new(Some("Engine"));
    table
        .column("Configuration")
        .column("Running")
        .column("Web Server Port")
        .column("CLI Server Port");
    table.row([
        project.config_path().display().to_string(),
        strbool(engine.is_some()).to_string(),
        meta.server
            .console_listener()
            .map_or_else(|| "(Disabled)".to_string(), |(_, port)| port.to_string()),
        project
            .server_info()
            .map_or_else(|| "(Stopped)".to_string(), |info| info.port.to_string()),
    ]);
    output.write_table(&table);

    if let Some(backlog) = engine
        .and_then(|snapshot| snapshot.backlog.as_ref())
        .filter(|backlog| backlog.is_notable())
    {
        output.write_table(&backlog.table());
    }

    if !statuses.is_empty() {
        let mut components = Table::new(Some("Components"));
        components
            .column("Address")
            .column("Enabled")
            .column("Running");
        for current in statuses {
            components.row([
                current.address.clone(),
                strbool(current.enabled.unwrap_or(false)).to_string(),
                strbool(current.running).to_string(),
            ]);
        }

        output.write_table(&components);
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn snapshot(value: serde_json::Value) -> EngineSnapshot {
        serde_json::from_value(value).expect("an engine snapshot")
    }

    #[test]
    fn an_idle_backlog_shows_no_table() {
        let idle = snapshot(
            json!({"backlog": {"records": 0, "memory_bytes": 0, "spool_bytes": 0,
            "dropped": {}, "corrupt": 0, "unreadable": 0}}),
        );

        assert!(!idle.backlog.unwrap().is_notable());
        assert!(snapshot(json!({"backlog": null})).backlog.is_none());
    }

    #[test]
    fn a_holding_backlog_shows_its_sizes_and_drops() {
        let holding = snapshot(json!({"backlog": {"records": 7, "memory_bytes": 1536,
            "spool_bytes": 3145728, "dropped": {"Particle": 2, "LogEntry": 5}, "corrupt": 1,
            "unreadable": 0}}))
        .backlog
        .unwrap();

        assert!(holding.is_notable());
        let table = holding.table().render(false);
        for cell in ["7", "1.5 KiB", "3.0 MiB", "LogEntry 5, Particle 2"] {
            assert!(table.contains(cell), "{cell} missing from\n{table}");
        }
    }

    #[test]
    fn the_metrics_table_keeps_the_newest_measurement_of_each_minute() {
        let measured = |timestamp: &str, cpu: f64| {
            json!({"timestamp": timestamp, "process": {"cpu": cpu, "memory": 1024},
                "system": {"cpu": 1.0, "memory": 2048}, "memory_total": 4096,
                "database_size": 512, "database_server": null, "disks": []})
        };
        let history: EngineMetricsHistory = serde_json::from_value(json!({
            "stored": [],
            "live": [
                measured("2026-12-01T10:29:10.5Z", 11.0),
                measured("2026-12-01T10:29:50.5Z", 22.0),
                measured("2026-12-01T10:30:05.5Z", 33.0),
            ],
        }))
        .unwrap();

        let table = history.table().render(false);

        assert!(!table.contains("11.0%"), "{table}");
        for cell in ["2026-12-01 10:29:50 UTC", "22.0%", "33.0%"] {
            assert!(table.contains(cell), "{cell} missing from\n{table}");
        }
    }
}

//! Commands that operate a running engine over its CLI server.

use std::collections::BTreeMap;

use ceres_config::ByteSize;
use serde::Deserialize;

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
    backlog: Option<EngineBacklog>,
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
}

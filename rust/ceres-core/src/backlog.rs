//! The engine's backlog of records the database refused, bound to asyncio.
//!
//! The backlog itself lives in `ceres-database`. This binding takes entities the way the
//! record writer does and drains through that writer, never holding the backlog's lock across
//! the write, so the event loop can keep adding records while the database answers slowly.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use ceres_database::{Backlog, BacklogClass, BacklogLimits};
use ceres_entities::Records;
use chrono::{DateTime, Utc};
use pyo3::exceptions::PyOSError;
use pyo3::prelude::*;
use pyo3_stub_gen::derive::{gen_stub_pyclass, gen_stub_pymethods};
use uuid::Uuid;

use crate::entities::{RecordTable, records_from_entities};
use crate::interop::to_value_error;
use crate::writer::RecordWriter;

/// The kebab-case name a backlog class reports under.
fn class_name(class: BacklogClass) -> &'static str {
    match class {
        BacklogClass::QuietLogs => "quiet-logs",
        BacklogClass::Particles => "particles",
        BacklogClass::LoudLogs => "loud-logs",
        BacklogClass::Messages => "messages",
        BacklogClass::Alerts => "alerts",
    }
}

/// Counts by class name, leaving out the classes that count nothing.
fn named_counts(counts: [u64; 5]) -> Vec<(&'static str, u64)> {
    BacklogClass::ALL
        .into_iter()
        .zip(counts)
        .filter(|(_, count)| *count > 0)
        .map(|(class, count)| (class_name(class), count))
        .collect()
}

/// The table, address, timestamp and ID of each record in written batches.
fn written_keys(batches: &[Records]) -> Vec<(RecordTable, String, DateTime<Utc>, Uuid)> {
    let mut keys = Vec::new();
    for batch in batches {
        match batch {
            Records::Messages(records) => keys.extend(records.iter().map(|record| {
                let address = record.address.to_string();
                (
                    RecordTable::Messages,
                    address,
                    record.timestamp.0,
                    record.id,
                )
            })),
            Records::Particles(records) => keys.extend(records.iter().map(|record| {
                let address = record.address.to_string();
                (
                    RecordTable::Particles,
                    address,
                    record.timestamp.0,
                    record.id,
                )
            })),
            Records::Alerts(records) => keys.extend(records.iter().map(|record| {
                let address = record.address.to_string();
                (RecordTable::Alerts, address, record.timestamp.0, record.id)
            })),
            Records::LogEntries(records) => keys.extend(records.iter().map(|record| {
                let address = record.address.to_string();
                (RecordTable::Logs, address, record.timestamp.0, record.id)
            })),
        }
    }

    keys
}

/// What adding records to a backlog did besides holding them.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen, get_all)]
pub struct RecordBacklogPush {
    /// Why the spool refused records, which then stayed in memory.
    spool_error: Option<String>,
    /// Records dropped to keep memory under the limit, by class name.
    dropped: Vec<(&'static str, u64)>,
}

/// The size of a backlog.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen, get_all)]
pub struct RecordBacklogStatus {
    /// Records held in memory and in the spool.
    records: u64,
    /// Encoded bytes held in memory.
    memory_bytes: u64,
    /// Encoded bytes in the spool not yet written.
    spool_bytes: u64,
    /// Records dropped since the backlog opened, by class name.
    dropped: Vec<(&'static str, u64)>,
    /// Spooled lines skipped because they did not decode.
    corrupt: u64,
    /// Spool segments skipped because they could not be read.
    unreadable: u64,
}

/// Records the database refused, held in memory and then in files until it takes them again.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen)]
pub struct RecordBacklog {
    backlog: Arc<Mutex<Backlog>>,
}

impl RecordBacklog {
    fn lock(&self) -> MutexGuard<'_, Backlog> {
        // A panic while holding the lock leaves a backlog whose fields stay consistent between
        // statements, so a poisoned lock is still usable.
        self.backlog
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[gen_stub_pymethods]
#[pymethods]
impl RecordBacklog {
    /// Open a backlog bounded by `memory` and `limit` bytes, spooling into `directory`, which
    /// may hold files an earlier process left. Without a directory it holds everything in
    /// memory.
    #[new]
    #[pyo3(signature = (memory, limit, directory=None))]
    fn new(memory: u64, limit: u64, directory: Option<PathBuf>) -> PyResult<Self> {
        let backlog = Backlog::new(BacklogLimits { memory, limit }, directory)
            .map_err(|error| PyOSError::new_err(error.to_string()))?;
        Ok(Self {
            backlog: Arc::new(Mutex::new(backlog)),
        })
    }

    /// Change the byte sizes that bound memory, applied from the next push.
    fn set_limits(&self, memory: u64, limit: u64) {
        self.lock().set_limits(BacklogLimits { memory, limit });
    }

    /// Whether the backlog holds no records.
    #[getter]
    fn empty(&self) -> bool {
        self.lock().is_empty()
    }

    /// The backlog's size.
    #[getter]
    fn status(&self) -> RecordBacklogStatus {
        let status = self.lock().status();
        RecordBacklogStatus {
            records: status.records,
            memory_bytes: status.memory_bytes,
            spool_bytes: status.spool_bytes,
            dropped: named_counts(status.dropped),
            corrupt: status.corrupt,
            unreadable: status.unreadable,
        }
    }

    /// Hold groups of record entities behind everything already held.
    ///
    /// Each group pairs a record table with the entities for it. Raises `ValueError` when an
    /// entity cannot extract natively, before anything is held.
    fn push(
        &self,
        py: Python<'_>,
        #[gen_stub(override_type(type_repr = "list[tuple[RecordTable, list[typing.Any]]]"))]
        groups: Vec<(RecordTable, Vec<Bound<'_, PyAny>>)>,
    ) -> PyResult<RecordBacklogPush> {
        let batches = groups
            .iter()
            .map(|(table, entities)| records_from_entities(*table, entities))
            .collect::<PyResult<Vec<_>>>()?;
        let outcome = py
            .detach(|| self.lock().push(batches))
            .map_err(to_value_error)?;
        Ok(RecordBacklogPush {
            spool_error: outcome.spool_error.map(|error| error.to_string()),
            dropped: named_counts(outcome.dropped),
        })
    }

    /// Write the oldest held records through `writer`, as an awaitable.
    ///
    /// Answers the table, address, timestamp and ID of each record written, or `None` when the
    /// backlog held nothing. Raises `ValueError` when the database refuses the write, keeping
    /// the records, and `OSError` when the spool cannot be read.
    #[gen_stub(override_return_type(
        type_repr = "typing.Awaitable[list[tuple[RecordTable, str, datetime.datetime, uuid.UUID]] | None]",
        imports = ("datetime", "typing", "uuid")
    ))]
    fn drain<'py>(&self, py: Python<'py>, writer: &RecordWriter) -> PyResult<Bound<'py, PyAny>> {
        let backlog = self.backlog.clone();
        let writer = writer.native();
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            let lock = || {
                backlog
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
            };
            let head = lock()
                .head()
                .map_err(|error| PyOSError::new_err(error.to_string()))?;
            let Some(head) = head else {
                return Ok(None);
            };

            writer.upsert(&head.batches).await.map_err(to_value_error)?;
            lock()
                .consume(head.place)
                .map_err(|error| PyOSError::new_err(error.to_string()))?;
            Ok(Some(written_keys(&head.batches)))
        })
    }

    /// Move the records held in memory to the spool so a later process writes them.
    ///
    /// Raises `OSError` when the spool cannot be written, keeping what did not move.
    fn persist(&self, py: Python<'_>) -> PyResult<()> {
        py.detach(|| self.lock().persist())
            .map_err(|error| PyOSError::new_err(error.to_string()))
    }

    /// The spool files skipped as unreadable since the last call, each with its error.
    fn take_skipped(&self) -> Vec<(PathBuf, String)> {
        self.lock()
            .take_skipped()
            .into_iter()
            .map(|(path, error)| (path, error.to_string()))
            .collect()
    }
}

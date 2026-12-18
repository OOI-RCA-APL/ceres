//! Readings of the resources the engine uses, for the engine page and its stored history.
//!
//! A sampler measures the engine process, the system, the disks holding the paths the engine
//! uses and the database. It keeps a live window of recent metrics in memory and folds them
//! into one summary per period for the database to keep.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use ceres_database::{RecordStore, TableSize};
use chrono::{DateTime, TimeDelta, Utc};
use pyo3::prelude::*;
use pyo3_stub_gen::derive::{gen_stub_pyclass, gen_stub_pymethods};
use serde::{Deserialize, Serialize};
use sysinfo::{
    CpuRefreshKind, DiskRefreshKind, Disks, MemoryRefreshKind, Pid, Process, ProcessRefreshKind,
    ProcessesToUpdate, RefreshKind, System,
};

use crate::interop::{to_python, to_value_error};
use crate::store::Store;

/// The CPU and memory a process or a whole machine uses.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct EngineUsage {
    /// Percent of the machine's whole CPU capacity, every core counted.
    pub cpu: f64,
    /// Resident memory in bytes.
    pub memory: u64,
}

impl EngineUsage {
    fn add(&mut self, process: &Process, cores: f64) {
        self.cpu += f64::from(process.cpu_usage()) / cores;
        self.memory += process.memory();
    }
}

/// The space on one disk.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EngineDisk {
    pub mount_point: PathBuf,
    pub used: u64,
    pub total: u64,
}

/// What a component runs: a routine, a scheduled job or a procedure call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ComponentRunKind {
    Routine,
    Job,
    Procedure,
}

/// The runs of one routine, job or procedure that ended within a span of time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ComponentRuns {
    pub kind: ComponentRunKind,
    pub name: String,
    pub count: u32,
    pub failures: u32,
    /// The runs' durations together in seconds.
    pub seconds: f64,
    /// The longest run in seconds.
    pub longest: f64,
}

impl ComponentRuns {
    fn absorb(&mut self, other: &Self) {
        self.count += other.count;
        self.failures += other.failures;
        self.seconds += other.seconds;
        self.longest = self.longest.max(other.longest);
    }
}

/// What one connection received within a span of time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ComponentConnection {
    pub name: String,
    pub bytes: u64,
    pub messages: u64,
    pub reconnects: u32,
    /// When the connection last received a message, `None` before it has.
    pub last_received: Option<DateTime<Utc>>,
}

impl ComponentConnection {
    fn absorb(&mut self, other: &Self) {
        self.bytes += other.bytes;
        self.messages += other.messages;
        self.reconnects += other.reconnects;
        self.last_received = self.last_received.max(other.last_received);
    }
}

/// What one component's connections received and what it ran within a span of time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ComponentMetrics {
    pub address: String,
    #[serde(default)]
    pub connections: Vec<ComponentConnection>,
    #[serde(default)]
    pub runs: Vec<ComponentRuns>,
}

impl ComponentMetrics {
    /// Add `other`'s counts to these, matching connections by name and runs by kind and name.
    ///
    /// Each component has a handful of connections and runs, so the linear matches cost less
    /// than building maps.
    fn absorb(&mut self, other: &Self) {
        for connection in &other.connections {
            match self
                .connections
                .iter_mut()
                .find(|existing| existing.name == connection.name)
            {
                Some(existing) => existing.absorb(connection),
                None => self.connections.push(connection.clone()),
            }
        }

        for runs in &other.runs {
            match self
                .runs
                .iter_mut()
                .find(|existing| existing.kind == runs.kind && existing.name == runs.name)
            {
                Some(existing) => existing.absorb(runs),
                None => self.runs.push(runs.clone()),
            }
        }
    }
}

/// One component's metrics over a span that starts at `timestamp`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ComponentMetricsReading<'a> {
    pub timestamp: DateTime<Utc>,
    pub connections: &'a [ComponentConnection],
    pub runs: &'a [ComponentRuns],
}

impl<'a> ComponentMetricsReading<'a> {
    fn find(
        timestamp: DateTime<Utc>,
        components: &'a [ComponentMetrics],
        address: &str,
    ) -> Option<Self> {
        components
            .iter()
            .find(|component| component.address == address)
            .map(|component| Self {
                timestamp,
                connections: &component.connections,
                runs: &component.runs,
            })
    }
}

/// Fold each component's metrics into `folded`, by address.
fn absorb_components(folded: &mut Vec<ComponentMetrics>, components: &[ComponentMetrics]) {
    for component in components {
        match folded
            .iter_mut()
            .find(|existing| existing.address == component.address)
        {
            Some(existing) => existing.absorb(component),
            None => folded.push(component.clone()),
        }
    }
}

/// Counts what one component's connections receive and what it runs until the sampler takes
/// the counts.
///
/// A count is one call and an uncontended lock, cheap enough for each chunk a connection
/// receives.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen)]
#[derive(Default)]
pub struct ComponentMetricsCounter {
    counts: Mutex<(Vec<ComponentConnection>, Vec<ComponentRuns>)>,
}

impl ComponentMetricsCounter {
    fn lock(&self) -> MutexGuard<'_, (Vec<ComponentConnection>, Vec<ComponentRuns>)> {
        // Each count completes in a few statements, so a poisoned lock still holds whole counts.
        self.counts
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn connection<'a>(
        connections: &'a mut Vec<ComponentConnection>,
        name: &str,
    ) -> &'a mut ComponentConnection {
        let index = match connections
            .iter()
            .position(|existing| existing.name == name)
        {
            Some(index) => index,
            None => {
                connections.push(ComponentConnection {
                    name: name.to_owned(),
                    bytes: 0,
                    messages: 0,
                    reconnects: 0,
                    last_received: None,
                });
                connections.len() - 1
            }
        };
        &mut connections[index]
    }

    fn ran(&self, kind: ComponentRunKind, name: &str, seconds: f64, failed: bool) {
        let ran = ComponentRuns {
            kind,
            name: name.to_owned(),
            count: 1,
            failures: u32::from(failed),
            seconds,
            longest: seconds,
        };
        let mut counts = self.lock();
        match counts
            .1
            .iter_mut()
            .find(|existing| existing.kind == kind && existing.name == name)
        {
            Some(existing) => existing.absorb(&ran),
            None => counts.1.push(ran),
        }
    }

    /// The counts for the component at `address`, `None` when there are none, starting over.
    fn take(&self, address: String) -> Option<ComponentMetrics> {
        let (connections, runs) = std::mem::take(&mut *self.lock());
        (!connections.is_empty() || !runs.is_empty()).then_some(ComponentMetrics {
            address,
            connections,
            runs,
        })
    }
}

#[gen_stub_pymethods]
#[pymethods]
impl ComponentMetricsCounter {
    #[new]
    fn new() -> Self {
        Self::default()
    }

    /// Count `size` bytes split into `messages` messages that `connection` received.
    fn received(&self, connection: &str, size: u64, messages: u64) {
        let mut counts = self.lock();
        let counted = Self::connection(&mut counts.0, connection);
        counted.bytes += size;
        counted.messages += messages;
        if messages > 0 {
            counted.last_received = Some(Utc::now());
        }
    }

    /// Count a reconnect of `connection`.
    fn reconnecting(&self, connection: &str) {
        Self::connection(&mut self.lock().0, connection).reconnects += 1;
    }

    /// Count a run of the routine `name` that ended after `seconds`.
    fn routine_ran(&self, name: &str, seconds: f64, failed: bool) {
        self.ran(ComponentRunKind::Routine, name, seconds, failed);
    }

    /// Count a run of the job `name` that ended after `seconds`.
    fn job_ran(&self, name: &str, seconds: f64, failed: bool) {
        self.ran(ComponentRunKind::Job, name, seconds, failed);
    }

    /// Count a call of the procedure `name` that ended after `seconds`.
    fn procedure_ran(&self, name: &str, seconds: f64, failed: bool) {
        self.ran(ComponentRunKind::Procedure, name, seconds, failed);
    }
}

/// One reading of every resource the engine uses.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct EngineMetrics {
    pub timestamp: DateTime<Utc>,
    pub process: EngineUsage,
    pub system: EngineUsage,
    /// The machine's memory in bytes.
    pub memory_total: u64,
    /// The database's size in bytes.
    pub database_size: u64,
    /// The PostgreSQL server's processes together, when they run on this machine.
    pub database_server: Option<EngineUsage>,
    pub disks: Vec<EngineDisk>,
    /// Each table's size and row estimate, largest first, on PostgreSQL only.
    pub tables: Vec<TableSize>,
    /// What each component did since the previous reading, read per component.
    #[serde(skip)]
    pub components: Vec<ComponentMetrics>,
}

/// The average and the maximum of one reading over a period.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct EngineSpread {
    pub average: f64,
    pub maximum: f64,
}

/// The metrics of one period folded into the row the database keeps.
///
/// Sizes and disk space are the period's last reading because they change slowly.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EngineMetricsSummary {
    /// The start of the period.
    pub timestamp: DateTime<Utc>,
    pub measurements: u32,
    pub process_cpu: EngineSpread,
    pub process_memory: EngineSpread,
    pub system_cpu: EngineSpread,
    pub system_memory: EngineSpread,
    pub database_cpu: Option<EngineSpread>,
    pub database_memory: Option<EngineSpread>,
    pub memory_total: u64,
    pub database_size: u64,
    pub disks: Vec<EngineDisk>,
    /// What each component did over the period, read per component.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub components: Vec<ComponentMetrics>,
}

/// A running average and maximum.
#[derive(Clone, Copy, Debug, Default)]
struct Accumulator {
    sum: f64,
    maximum: f64,
    count: u32,
}

impl Accumulator {
    fn add(&mut self, value: f64) {
        self.maximum = if self.count == 0 {
            value
        } else {
            self.maximum.max(value)
        };
        self.sum += value;
        self.count += 1;
    }

    fn spread(&self) -> Option<EngineSpread> {
        (self.count > 0).then(|| EngineSpread {
            average: self.sum / f64::from(self.count),
            maximum: self.maximum,
        })
    }
}

/// The metrics of the period in progress.
struct Period {
    start: DateTime<Utc>,
    process_cpu: Accumulator,
    process_memory: Accumulator,
    system_cpu: Accumulator,
    system_memory: Accumulator,
    database_cpu: Accumulator,
    database_memory: Accumulator,
    components: Vec<ComponentMetrics>,
    last: EngineMetrics,
}

impl Period {
    fn new(start: DateTime<Utc>, metrics: &EngineMetrics) -> Self {
        let mut period = Self {
            start,
            process_cpu: Accumulator::default(),
            process_memory: Accumulator::default(),
            system_cpu: Accumulator::default(),
            system_memory: Accumulator::default(),
            database_cpu: Accumulator::default(),
            database_memory: Accumulator::default(),
            components: Vec::new(),
            last: metrics.clone(),
        };
        period.add(metrics);
        period
    }

    fn add(&mut self, metrics: &EngineMetrics) {
        self.process_cpu.add(metrics.process.cpu);
        self.process_memory.add(metrics.process.memory as f64);
        self.system_cpu.add(metrics.system.cpu);
        self.system_memory.add(metrics.system.memory as f64);
        if let Some(server) = &metrics.database_server {
            self.database_cpu.add(server.cpu);
            self.database_memory.add(server.memory as f64);
        }

        absorb_components(&mut self.components, &metrics.components);
        self.last = metrics.clone();
    }

    fn summary(self) -> EngineMetricsSummary {
        EngineMetricsSummary {
            timestamp: self.start,
            measurements: self.process_cpu.count,
            process_cpu: self.process_cpu.spread().unwrap_or_default(),
            process_memory: self.process_memory.spread().unwrap_or_default(),
            system_cpu: self.system_cpu.spread().unwrap_or_default(),
            system_memory: self.system_memory.spread().unwrap_or_default(),
            database_cpu: self.database_cpu.spread(),
            database_memory: self.database_memory.spread(),
            memory_total: self.last.memory_total,
            database_size: self.last.database_size,
            disks: self.last.disks,
            components: self.components,
        }
    }
}

/// Recent metrics and the period being folded, whatever reads them.
pub struct EngineMetricsHistory {
    live: TimeDelta,
    period: TimeDelta,
    recent: VecDeque<EngineMetrics>,
    current: Option<Period>,
}

impl EngineMetricsHistory {
    pub fn new(live: TimeDelta, period: TimeDelta) -> Self {
        Self {
            live,
            period,
            recent: VecDeque::new(),
            current: None,
        }
    }

    /// Keep one measurement, answering the summary of the period it closes, if any.
    ///
    /// Periods align to multiples of their length since the Unix epoch, so stored rows share
    /// boundaries across restarts. Metrics must arrive in time order.
    pub fn push(&mut self, metrics: EngineMetrics) -> Option<EngineMetricsSummary> {
        let start = self.period_start(metrics.timestamp);
        let closed = match &mut self.current {
            Some(current) if current.start == start => {
                current.add(&metrics);
                None
            }
            current => current
                .replace(Period::new(start, &metrics))
                .map(Period::summary),
        };
        let horizon = metrics.timestamp - self.live;
        while self
            .recent
            .front()
            .is_some_and(|oldest| oldest.timestamp < horizon)
        {
            self.recent.pop_front();
        }

        self.recent.push_back(metrics);
        closed
    }

    /// The metrics after `after`, oldest first, or all metrics in the live window.
    pub fn recent(&self, after: Option<DateTime<Utc>>) -> impl Iterator<Item = &EngineMetrics> {
        // Metrics arrive in time order, so a binary search finds the first one.
        let first = after.map_or(0, |after| {
            self.recent
                .partition_point(|metrics| metrics.timestamp <= after)
        });
        self.recent.range(first..)
    }

    /// The newest metrics.
    pub fn latest(&self) -> Option<&EngineMetrics> {
        self.recent.back()
    }

    /// The component at `address` in each reading after `after`, oldest first.
    pub fn component_recent<'a>(
        &'a self,
        address: &'a str,
        after: Option<DateTime<Utc>>,
    ) -> impl Iterator<Item = ComponentMetricsReading<'a>> {
        self.recent(after).filter_map(move |metrics| {
            ComponentMetricsReading::find(metrics.timestamp, &metrics.components, address)
        })
    }

    fn period_start(&self, timestamp: DateTime<Utc>) -> DateTime<Utc> {
        let length = self.period.num_milliseconds().max(1);
        let millis = timestamp.timestamp_millis();
        // Rebuilt from whole milliseconds, since a measurement's sub-millisecond part would
        // otherwise give every measurement a period of its own.
        DateTime::from_timestamp_millis(millis - millis.rem_euclid(length)).unwrap_or(timestamp)
    }
}

/// Reads the engine process, the system and the disks through `sysinfo`.
struct Readers {
    system: System,
    disks: Disks,
    /// Indices into `disks` of the disks holding the engine's paths, one entry per disk.
    ///
    /// The disk list is read once, so a disk mounted after the engine starts goes unwatched.
    watched: Vec<usize>,
    process: Pid,
    cores: f64,
}

impl Readers {
    fn new(paths: &[PathBuf]) -> Result<Self, sysinfo::Error> {
        let system = System::new_with_specifics(
            RefreshKind::nothing()
                .with_cpu(CpuRefreshKind::nothing().with_usage())
                .with_memory(MemoryRefreshKind::nothing().with_ram()),
        )?;
        let disks =
            Disks::new_with_refreshed_list_specifics(DiskRefreshKind::nothing().with_storage())?;
        let mut watched: Vec<usize> = paths
            .iter()
            .filter_map(|path| holding_disk(&disks, path))
            .collect();
        watched.sort_unstable();
        watched.dedup();
        Ok(Self {
            cores: system.cpus().len().max(1) as f64,
            system,
            disks,
            watched,
            process: sysinfo::get_current_pid()?,
        })
    }

    /// Read everything once, the database's size given.
    ///
    /// Following a PostgreSQL backend process refreshes every process, a read of each one's
    /// stat file on Linux, because the server's processes come and go. Without one it
    /// refreshes only the engine's own process.
    fn read(&mut self, database_size: u64, backend: Option<Pid>) -> EngineMetrics {
        let kind = ProcessRefreshKind::nothing()
            .with_cpu()
            .with_memory()
            .without_tasks();
        let own = [self.process];
        let processes = match backend {
            Some(_) => ProcessesToUpdate::All,
            None => ProcessesToUpdate::Some(&own),
        };
        self.system
            .refresh_processes_specifics(processes, true, kind);
        self.system.refresh_cpu_usage();
        self.system.refresh_memory();
        for &index in &self.watched {
            self.disks[index].refresh_specifics(DiskRefreshKind::nothing().with_storage());
        }

        let mut process = EngineUsage::default();
        if let Some(own) = self.system.process(self.process) {
            process.add(own, self.cores);
        }

        EngineMetrics {
            timestamp: Utc::now(),
            process,
            system: EngineUsage {
                cpu: f64::from(self.system.global_cpu_usage()),
                memory: self.system.used_memory(),
            },
            memory_total: self.system.total_memory(),
            database_size,
            database_server: backend.and_then(|backend| self.server_usage(backend)),
            disks: self
                .watched
                .iter()
                .map(|&index| {
                    let disk = &self.disks[index];
                    EngineDisk {
                        mount_point: disk.mount_point().to_path_buf(),
                        used: disk.total_space().saturating_sub(disk.available_space()),
                        total: disk.total_space(),
                    }
                })
                .collect(),
            tables: Vec::new(),
            components: Vec::new(),
        }
    }

    /// The PostgreSQL server serving `backend`, when it runs on this machine.
    ///
    /// The server is the backend's parent and every process the parent started. A backend
    /// whose ID matches an unrelated local process is told apart by its name.
    fn server_usage(&self, backend: Pid) -> Option<EngineUsage> {
        let is_postgres = |process: &Process| process.name().to_string_lossy().contains("postgres");
        let backend = self
            .system
            .process(backend)
            .filter(|process| is_postgres(process))?;
        let server = backend
            .parent()
            .filter(|parent| self.system.process(*parent).is_some_and(is_postgres))
            .unwrap_or_else(|| backend.pid());
        let mut usage = EngineUsage::default();
        for process in self.system.processes().values() {
            if process.pid() == server || process.parent() == Some(server) {
                usage.add(process, self.cores);
            }
        }

        Some(usage)
    }
}

/// The index of the disk whose mount point holds `path`, the deepest one when mounts nest.
fn holding_disk(disks: &Disks, path: &Path) -> Option<usize> {
    let path = path.canonicalize().ok()?;
    disks
        .iter()
        .enumerate()
        .filter(|(_, disk)| path.starts_with(disk.mount_point()))
        .max_by_key(|(_, disk)| disk.mount_point().components().count())
        .map(|(index, _)| index)
}

struct Sampler {
    readers: Readers,
    history: EngineMetricsHistory,
    keep: TimeDelta,
}

/// Reads the resources the engine uses, keeps their recent history and stores one summary
/// per period.
#[gen_stub_pyclass]
#[pyclass(module = "ceres.__internal__.core", frozen)]
pub struct EngineMetricsSampler {
    sampler: Arc<Mutex<Sampler>>,
}

impl EngineMetricsSampler {
    fn lock(sampler: &Mutex<Sampler>) -> MutexGuard<'_, Sampler> {
        // A panic while holding the lock leaves readers and history consistent between
        // statements, so a poisoned lock is still usable.
        sampler
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

#[gen_stub_pymethods]
#[pymethods]
impl EngineMetricsSampler {
    /// Watch the disks holding `paths`, keep metrics in memory for `live`, store a summary
    /// every `period` and delete stored summaries older than `keep`.
    #[new]
    fn new(
        paths: Vec<PathBuf>,
        live: TimeDelta,
        period: TimeDelta,
        keep: TimeDelta,
    ) -> PyResult<Self> {
        let readers = Readers::new(&paths).map_err(to_value_error)?;
        Ok(Self {
            sampler: Arc::new(Mutex::new(Sampler {
                readers,
                history: EngineMetricsHistory::new(live, period),
                keep,
            })),
        })
    }

    /// Read every resource once, with what each `(address, counter)` in `counters` counted since
    /// the previous reading, and store the summary of the period the reading closes, awaitable.
    fn measure<'py>(
        &self,
        py: Python<'py>,
        store: &Store,
        counters: Vec<(String, PyRef<'py, ComponentMetricsCounter>)>,
    ) -> PyResult<Bound<'py, PyAny>> {
        let components: Vec<ComponentMetrics> = counters
            .into_iter()
            .filter_map(|(address, counter)| counter.take(address))
            .collect();
        let sampler = self.sampler.clone();
        let store: Arc<RecordStore> = store.store.clone();
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            let size = store.size().await.map_err(to_value_error)?;
            let backend = store
                .server_process()
                .await
                .map_err(to_value_error)?
                .map(Pid::from_u32);
            let tables = store.table_sizes().await.map_err(to_value_error)?;
            let (summary, keep) = tokio::task::spawn_blocking(move || {
                let mut sampler = Self::lock(&sampler);
                let metrics = EngineMetrics {
                    tables,
                    components,
                    ..sampler.readers.read(size, backend)
                };
                (sampler.history.push(metrics), sampler.keep)
            })
            .await
            .map_err(to_value_error)?;
            if let Some(summary) = summary {
                store
                    .put_engine_metrics(summary.timestamp, &summary)
                    .await
                    .map_err(to_value_error)?;
                store
                    .delete_engine_metrics(summary.timestamp - keep)
                    .await
                    .map_err(to_value_error)?;
            }

            Ok(())
        })
    }

    /// The metrics after `after`, oldest first, as mappings.
    #[pyo3(signature = (after=None))]
    fn recent(&self, py: Python<'_>, after: Option<DateTime<Utc>>) -> PyResult<Py<PyAny>> {
        let sampler = Self::lock(&self.sampler);
        to_python(py, &sampler.history.recent(after).collect::<Vec<_>>())
    }

    /// The newest metrics as a mapping, `None` before the first measurement.
    fn latest(&self, py: Python<'_>) -> PyResult<Py<PyAny>> {
        let sampler = Self::lock(&self.sampler);
        to_python(py, &sampler.history.latest())
    }

    /// When the oldest measurement in memory was taken, `None` before the first.
    fn oldest(&self) -> Option<DateTime<Utc>> {
        let sampler = Self::lock(&self.sampler);
        sampler
            .history
            .recent(None)
            .next()
            .map(|metrics| metrics.timestamp)
    }

    /// The stored summaries from `after` on, oldest first, as an awaitable list of mappings.
    ///
    /// Each component's metrics are left out, read through `component_stored`.
    #[staticmethod]
    fn stored<'py>(
        py: Python<'py>,
        store: &Store,
        after: DateTime<Utc>,
    ) -> PyResult<Bound<'py, PyAny>> {
        let store: Arc<RecordStore> = store.store.clone();
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            let mut summaries: Vec<EngineMetricsSummary> =
                store.engine_metrics(after).await.map_err(to_value_error)?;
            for summary in &mut summaries {
                summary.components.clear();
            }

            Python::attach(|py| to_python(py, &summaries))
        })
    }

    /// The component at `address` in each reading after `after`, oldest first, as mappings.
    #[pyo3(signature = (address, after=None))]
    fn component_recent(
        &self,
        py: Python<'_>,
        address: &str,
        after: Option<DateTime<Utc>>,
    ) -> PyResult<Py<PyAny>> {
        let sampler = Self::lock(&self.sampler);
        to_python(
            py,
            &sampler
                .history
                .component_recent(address, after)
                .collect::<Vec<_>>(),
        )
    }

    /// The component at `address` in each stored summary from `after` on, oldest first, as an
    /// awaitable list of mappings.
    #[staticmethod]
    fn component_stored<'py>(
        py: Python<'py>,
        store: &Store,
        address: String,
        after: DateTime<Utc>,
    ) -> PyResult<Bound<'py, PyAny>> {
        let store: Arc<RecordStore> = store.store.clone();
        pyo3_async_runtimes::tokio::future_into_py(py, async move {
            let summaries: Vec<EngineMetricsSummary> =
                store.engine_metrics(after).await.map_err(to_value_error)?;
            let readings: Vec<_> = summaries
                .iter()
                .filter_map(|summary| {
                    ComponentMetricsReading::find(summary.timestamp, &summary.components, &address)
                })
                .collect();
            Python::attach(|py| to_python(py, &readings))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(seconds: i64) -> DateTime<Utc> {
        DateTime::from_timestamp(seconds, 0).expect("the time is in range")
    }

    fn metrics_at(seconds: i64, cpu: f64, server: Option<f64>) -> EngineMetrics {
        EngineMetrics {
            timestamp: at(seconds),
            process: EngineUsage { cpu, memory: 10 },
            system: EngineUsage {
                cpu: cpu * 2.0,
                memory: 100,
            },
            memory_total: 1000,
            database_size: seconds as u64,
            database_server: server.map(|cpu| EngineUsage { cpu, memory: 5 }),
            disks: Vec::new(),
            tables: Vec::new(),
            components: Vec::new(),
        }
    }

    fn component(name: &str, bytes: u64, seconds: f64, failed: bool) -> ComponentMetrics {
        ComponentMetrics {
            address: "@device".into(),
            connections: vec![ComponentConnection {
                name: name.into(),
                bytes,
                messages: 1,
                reconnects: 0,
                last_received: Some(at(bytes as i64)),
            }],
            runs: vec![ComponentRuns {
                kind: ComponentRunKind::Job,
                name: "poll".into(),
                count: 1,
                failures: u32::from(failed),
                seconds,
                longest: seconds,
            }],
        }
    }

    #[test]
    fn a_counter_starts_over_once_taken() {
        let counter = ComponentMetricsCounter::new();
        counter.received("data", 10, 0);
        counter.received("data", 20, 2);
        counter.reconnecting("data");
        counter.job_ran("poll", 1.5, true);

        let taken = counter.take("@device".into()).expect("the counter counted");

        let [data] = taken.connections.as_slice() else {
            panic!("one connection, read {:?}", taken.connections);
        };
        assert_eq!((data.bytes, data.messages, data.reconnects), (30, 2, 1));
        assert!(data.last_received.is_some());
        assert_eq!(taken.runs[0].failures, 1);
        assert_eq!(counter.take("@device".into()), None);
    }

    #[test]
    fn a_period_adds_up_each_components_metrics() {
        let mut history = EngineMetricsHistory::new(TimeDelta::hours(1), TimeDelta::minutes(1));
        let with = |seconds, components| EngineMetrics {
            components,
            ..metrics_at(seconds, 0.0, None)
        };

        history.push(with(60, vec![component("data", 10, 2.0, false)]));
        history.push(with(65, vec![component("data", 30, 4.0, true)]));
        history.push(with(70, vec![component("control", 5, 1.0, false)]));
        let recent: Vec<_> = history
            .component_recent("@device", Some(at(60)))
            .map(|reading| reading.timestamp)
            .collect();
        let summary = history
            .push(with(120, Vec::new()))
            .expect("the measurement at 120 s closes the first minute");

        assert_eq!(recent, vec![at(65), at(70)]);
        let [device] = summary.components.as_slice() else {
            panic!("one component, read {:?}", summary.components);
        };
        assert_eq!(
            device
                .connections
                .iter()
                .map(|connection| (
                    connection.name.as_str(),
                    connection.bytes,
                    connection.messages
                ))
                .collect::<Vec<_>>(),
            vec![("data", 40, 2), ("control", 5, 1)]
        );
        assert_eq!(device.connections[0].last_received, Some(at(30)));
        assert_eq!(
            device.runs,
            vec![ComponentRuns {
                kind: ComponentRunKind::Job,
                name: "poll".into(),
                count: 3,
                failures: 1,
                seconds: 7.0,
                longest: 4.0,
            }]
        );
    }

    #[test]
    fn a_period_closes_when_metrics_fall_past_it() {
        let mut history = EngineMetricsHistory::new(TimeDelta::hours(1), TimeDelta::minutes(1));

        assert_eq!(history.push(metrics_at(60, 1.0, Some(4.0))), None);
        assert_eq!(history.push(metrics_at(65, 3.0, None)), None);
        let summary = history
            .push(metrics_at(120, 9.0, None))
            .expect("the measurement at 120 s closes the first minute");

        assert_eq!(summary.timestamp, at(60));
        assert_eq!(summary.measurements, 2);
        assert_eq!(
            summary.process_cpu,
            EngineSpread {
                average: 2.0,
                maximum: 3.0
            }
        );
        assert_eq!(
            summary.database_cpu,
            Some(EngineSpread {
                average: 4.0,
                maximum: 4.0
            })
        );
        assert_eq!(
            summary.database_size, 65,
            "sizes are the period's last reading"
        );
    }

    #[test]
    fn measurements_off_whole_milliseconds_share_their_minute() {
        let mut history = EngineMetricsHistory::new(TimeDelta::hours(1), TimeDelta::minutes(1));
        let off = |seconds, micros| EngineMetrics {
            timestamp: at(seconds) + TimeDelta::microseconds(micros),
            ..metrics_at(seconds, 1.0, None)
        };

        assert_eq!(history.push(off(60, 103)), None);
        assert_eq!(history.push(off(65, 749)), None);
        let summary = history
            .push(off(120, 26))
            .expect("the measurement at 120 s closes the first minute");

        assert_eq!((summary.timestamp, summary.measurements), (at(60), 2));
    }

    #[test]
    fn the_live_window_drops_metrics_older_than_it() {
        let mut history = EngineMetricsHistory::new(TimeDelta::seconds(10), TimeDelta::minutes(1));
        for seconds in [0, 5, 10, 15] {
            history.push(metrics_at(seconds, 0.0, None));
        }

        let kept = |after| {
            history
                .recent(after)
                .map(|metrics| metrics.timestamp)
                .collect::<Vec<_>>()
        };
        assert_eq!(kept(None), vec![at(5), at(10), at(15)]);
        assert_eq!(kept(Some(at(10))), vec![at(15)]);
    }

    #[test]
    fn a_reading_covers_the_engine_and_the_disk_holding_a_path() {
        let directory = tempfile::tempdir().expect("the temporary directory is made");
        let mut readers =
            Readers::new(&[directory.path().to_path_buf()]).expect("the system reads");

        let metrics = readers.read(7, None);

        assert!(metrics.process.memory > 0);
        assert!(metrics.memory_total >= metrics.system.memory);
        assert_eq!(metrics.database_size, 7);
        assert_eq!(metrics.database_server, None);
        let [disk] = metrics.disks.as_slice() else {
            panic!("one disk holds the directory, read {:?}", metrics.disks);
        };
        assert!(disk.total >= disk.used && disk.total > 0);
    }
}

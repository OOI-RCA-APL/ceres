//! Records the database refused, held until it takes them again.
//!
//! Records wait as chunks of at most [`CHUNK_RECORDS`] records of one [`BacklogClass`], each
//! encoded as JSON lines, so a chunk's size is its exact encoded bytes. Chunks sit in memory up
//! to the configured memory size and append to numbered segment files in the spool directory
//! past it. A segment is deleted as soon as its last record is written, which frees disk while
//! the backlog drains. When the spool cannot be written, chunks stay in memory up to the hard
//! limit, past which the oldest chunk of the cheapest class drops.
//!
//! Memory chunks drain before spool segments. That is arrival order except for a chunk the
//! spool refused, which waits in memory and so drains before older spooled records. Upserts
//! keyed by record ID make the order matter only to readers watching records arrive.

use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use ceres_entities::{Alert, Level, LogEntry, Message, Particle, Records};
use serde::{Deserialize, Serialize};

/// The most records one chunk holds, and so the most one drain step writes.
pub const CHUNK_RECORDS: usize = 1000;

/// The size at which the spool starts a new segment.
const SEGMENT_BYTES: u64 = 64 << 20;

/// The suffix of a spool segment file, whose stem is its number.
const SEGMENT_SUFFIX: &str = "jsonl";

/// A kind of record, in the order the backlog drops them when it must, cheapest first.
///
/// Messages outlast particles because playback rebuilds particles from messages. Alerts go
/// last because they are few, small and need a person.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BacklogClass {
    /// Debug and info log entries.
    QuietLogs,
    Particles,
    /// Warning, error and critical log entries.
    LoudLogs,
    Messages,
    Alerts,
}

impl BacklogClass {
    pub const ALL: [Self; 5] = [
        Self::QuietLogs,
        Self::Particles,
        Self::LoudLogs,
        Self::Messages,
        Self::Alerts,
    ];

    fn index(self) -> usize {
        self as usize
    }
}

/// The byte sizes that bound the memory a backlog holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BacklogLimits {
    /// Encoded bytes held in memory before chunks spill to the spool.
    pub memory: u64,
    /// Encoded bytes held in memory when the spool fails, past which chunks drop.
    pub limit: u64,
}

/// One record as a backlog line, tagged with its table.
#[derive(Serialize, Deserialize)]
#[serde(tag = "table", content = "record", rename_all = "kebab-case")]
enum BacklogRecord {
    Message(Message),
    Particle(Particle),
    Alert(Alert),
    LogEntry(LogEntry),
}

/// Records of one class encoded as JSON lines.
struct BacklogChunk {
    /// Identifies the chunk while a drain writes it, since a drop may remove it meanwhile.
    serial: u64,
    class: BacklogClass,
    records: u64,
    lines: Vec<u8>,
}

impl BacklogChunk {
    fn encode(
        serial: u64,
        class: BacklogClass,
        records: impl ExactSizeIterator<Item = BacklogRecord>,
    ) -> serde_json::Result<Self> {
        let count = records.len() as u64;
        let mut lines = Vec::new();
        for record in records {
            serde_json::to_writer(&mut lines, &record)?;
            lines.push(b'\n');
        }

        Ok(Self {
            serial,
            class,
            records: count,
            lines,
        })
    }

    fn bytes(&self) -> u64 {
        self.lines.len() as u64
    }
}

/// Decode JSON lines into one batch per table, counting the lines that do not decode.
fn decode(lines: &[u8]) -> (Vec<Records>, u64) {
    let mut messages = Vec::new();
    let mut particles = Vec::new();
    let mut alerts = Vec::new();
    let mut entries = Vec::new();
    let mut corrupt = 0;
    for line in lines.split(|byte| *byte == b'\n') {
        if line.is_empty() {
            continue;
        }

        match serde_json::from_slice(line) {
            Ok(BacklogRecord::Message(message)) => messages.push(message),
            Ok(BacklogRecord::Particle(particle)) => particles.push(particle),
            Ok(BacklogRecord::Alert(alert)) => alerts.push(alert),
            Ok(BacklogRecord::LogEntry(entry)) => entries.push(entry),
            Err(_) => corrupt += 1,
        }
    }

    let batches = [
        Records::Messages(messages),
        Records::Particles(particles),
        Records::Alerts(alerts),
        Records::LogEntries(entries),
    ]
    .into_iter()
    .filter(|batch| !batch.is_empty())
    .collect();
    (batches, corrupt)
}

/// Split one batch into chunks of one class each, at most [`CHUNK_RECORDS`] records apiece.
fn classes(records: Records) -> Vec<(BacklogClass, Vec<BacklogRecord>)> {
    match records {
        Records::Messages(messages) => vec![(
            BacklogClass::Messages,
            messages.into_iter().map(BacklogRecord::Message).collect(),
        )],
        Records::Particles(particles) => vec![(
            BacklogClass::Particles,
            particles.into_iter().map(BacklogRecord::Particle).collect(),
        )],
        Records::Alerts(alerts) => vec![(
            BacklogClass::Alerts,
            alerts.into_iter().map(BacklogRecord::Alert).collect(),
        )],
        Records::LogEntries(entries) => {
            let (loud, quiet): (Vec<_>, Vec<_>) = entries
                .into_iter()
                .partition(|entry| entry.level >= Level::Warning);
            vec![
                (
                    BacklogClass::QuietLogs,
                    quiet.into_iter().map(BacklogRecord::LogEntry).collect(),
                ),
                (
                    BacklogClass::LoudLogs,
                    loud.into_iter().map(BacklogRecord::LogEntry).collect(),
                ),
            ]
        }
    }
}

/// A spool segment file, named by its number.
struct BacklogSegment {
    number: u64,
    bytes: u64,
    records: u64,
}

/// The segment files of the spool directory, oldest first.
struct BacklogSpool {
    directory: PathBuf,
    segments: VecDeque<BacklogSegment>,
    /// Bytes of the head segment already written to the database.
    cursor: u64,
    /// The open tail segment, appended to until it reaches [`SEGMENT_BYTES`].
    tail: Option<File>,
    /// The number of the next segment, past every segment file found, read or not.
    next: u64,
    /// Segments skipped as unreadable and not yet reported.
    skipped: Vec<(PathBuf, io::Error)>,
    /// Segments skipped as unreadable since the spool opened.
    unreadable: u64,
}

impl BacklogSpool {
    /// List the segments an earlier process left behind, counting their records.
    ///
    /// A segment that cannot be read is skipped and left on disk.
    fn open(directory: PathBuf) -> io::Result<Self> {
        let mut segments = Vec::new();
        let mut skipped = Vec::new();
        let mut next = 0;
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => Some(entries),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };

        for entry in entries.into_iter().flatten() {
            let path = entry?.path();
            let number = path
                .extension()
                .filter(|extension| *extension == SEGMENT_SUFFIX)
                .and_then(|_| path.file_stem()?.to_str()?.parse::<u64>().ok());
            let Some(number) = number else {
                continue;
            };

            match Self::measure(&path) {
                Ok((bytes, records)) => segments.push(BacklogSegment {
                    number,
                    bytes,
                    records,
                }),
                Err(error) => skipped.push((path, error)),
            }

            next = next.max(number + 1);
        }

        segments.sort_by_key(|segment| segment.number);
        Ok(Self {
            directory,
            segments: segments.into(),
            cursor: 0,
            tail: None,
            next,
            unreadable: skipped.len() as u64,
            skipped,
        })
    }

    /// A segment's size and its count of lines.
    fn measure(path: &Path) -> io::Result<(u64, u64)> {
        let mut lines = 0;
        for byte in BufReader::new(File::open(path)?).bytes() {
            lines += u64::from(byte? == b'\n');
        }

        Ok((fs::metadata(path)?.len(), lines))
    }

    /// Give up on the head segment, which could not be read, leaving its file in place.
    fn skip_head(&mut self, error: io::Error) {
        let Some(segment) = self.segments.pop_front() else {
            return;
        };

        if self.segments.is_empty() {
            self.tail = None;
        }

        self.cursor = 0;
        self.unreadable += 1;
        self.skipped.push((self.path(segment.number), error));
    }

    fn path(&self, number: u64) -> PathBuf {
        self.directory
            .join(format!("{number:010}.{SEGMENT_SUFFIX}"))
    }

    fn bytes(&self) -> u64 {
        self.segments
            .iter()
            .map(|segment| segment.bytes)
            .sum::<u64>()
            - self.cursor
    }

    fn records(&self) -> u64 {
        self.segments.iter().map(|segment| segment.records).sum()
    }

    /// Append a chunk to the tail segment, starting a new segment when the tail is full.
    fn append(&mut self, chunk: &BacklogChunk) -> io::Result<()> {
        let full = self
            .segments
            .back()
            .is_none_or(|segment| segment.bytes >= SEGMENT_BYTES);
        if self.tail.is_none() || full {
            let number = self.next;
            self.next += 1;
            fs::create_dir_all(&self.directory)?;
            let file = OpenOptions::new()
                .create_new(true)
                .append(true)
                .open(self.path(number))?;
            self.tail = Some(file);
            self.segments.push_back(BacklogSegment {
                number,
                bytes: 0,
                records: 0,
            });
        }

        let (Some(tail), Some(segment)) = (self.tail.as_mut(), self.segments.back_mut()) else {
            unreachable!("a tail segment was opened above");
        };
        tail.write_all(&chunk.lines)?;
        segment.bytes += chunk.bytes();
        segment.records += chunk.records;
        Ok(())
    }

    /// Read up to [`CHUNK_RECORDS`] lines from the head segment, with the cursor they end at.
    fn head(&self) -> io::Result<Option<(u64, Vec<u8>, u64)>> {
        let Some(segment) = self.segments.front() else {
            return Ok(None);
        };

        let mut file = File::open(self.path(segment.number))?;
        file.seek(SeekFrom::Start(self.cursor))?;
        let mut reader = BufReader::new(file);
        let mut lines = Vec::new();
        let mut records = 0;
        while records < CHUNK_RECORDS && reader.read_until(b'\n', &mut lines)? > 0 {
            records += 1;
        }

        let end = self.cursor + lines.len() as u64;
        Ok(Some((segment.number, lines, end)))
    }

    /// Mark the head segment written up to `end`, deleting it once all of it is.
    fn consume(&mut self, number: u64, end: u64, records: u64) -> io::Result<()> {
        let Some(segment) = self.segments.front_mut() else {
            return Ok(());
        };
        if segment.number != number {
            return Ok(());
        }

        self.cursor = end;
        segment.records = segment.records.saturating_sub(records);
        if self.cursor < segment.bytes {
            return Ok(());
        }

        if self.segments.len() == 1 {
            self.tail = None;
        }

        self.segments.pop_front();
        self.cursor = 0;
        fs::remove_file(self.path(number))
    }
}

/// Where the records a drain is writing came from, to consume them once written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BacklogPlace {
    Memory { serial: u64 },
    Spool { number: u64, end: u64, records: u64 },
}

/// The records at the head of the backlog, to write and then consume.
pub struct BacklogHead {
    pub batches: Vec<Records>,
    pub place: BacklogPlace,
}

/// What a push did besides holding its records, for the caller to report.
#[derive(Debug, Default)]
pub struct BacklogPush {
    /// The spool failed and the records stayed in memory.
    pub spool_error: Option<io::Error>,
    /// Records dropped to keep memory under the limit, by class.
    pub dropped: [u64; 5],
}

/// The size of a backlog, for status reports.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BacklogStatus {
    pub records: u64,
    pub memory_bytes: u64,
    pub spool_bytes: u64,
    /// Records dropped since the backlog was made, by class.
    pub dropped: [u64; 5],
    /// Spooled lines that did not decode, from a write a crash tore, skipped.
    pub corrupt: u64,
    /// Spool segments that could not be read, skipped and left on disk.
    pub unreadable: u64,
}

/// Records the database refused, in memory and then in the spool.
pub struct Backlog {
    limits: BacklogLimits,
    memory: VecDeque<BacklogChunk>,
    memory_bytes: u64,
    memory_records: u64,
    spool: Option<BacklogSpool>,
    serial: u64,
    dropped: [u64; 5],
    corrupt: u64,
}

impl Backlog {
    /// Make a backlog spooling into `directory`, which may hold segments an earlier process
    /// left. With no directory it holds everything in memory.
    pub fn new(limits: BacklogLimits, directory: Option<PathBuf>) -> io::Result<Self> {
        Ok(Self {
            limits,
            memory: VecDeque::new(),
            memory_bytes: 0,
            memory_records: 0,
            spool: directory.map(BacklogSpool::open).transpose()?,
            serial: 0,
            dropped: [0; 5],
            corrupt: 0,
        })
    }

    pub fn is_empty(&self) -> bool {
        self.status().records == 0
    }

    pub fn set_limits(&mut self, limits: BacklogLimits) {
        self.limits = limits;
    }

    pub fn status(&self) -> BacklogStatus {
        BacklogStatus {
            records: self.memory_records + self.spool.as_ref().map_or(0, BacklogSpool::records),
            memory_bytes: self.memory_bytes,
            spool_bytes: self.spool.as_ref().map_or(0, BacklogSpool::bytes),
            dropped: self.dropped,
            corrupt: self.corrupt,
            unreadable: self.spool.as_ref().map_or(0, |spool| spool.unreadable),
        }
    }

    /// The spool segments skipped as unreadable since the last call, with their errors.
    pub fn take_skipped(&mut self) -> Vec<(PathBuf, io::Error)> {
        self.spool
            .as_mut()
            .map(|spool| spool.skipped.drain(..).collect())
            .unwrap_or_default()
    }

    /// The spool directory, when the backlog has one.
    pub fn directory(&self) -> Option<&Path> {
        self.spool.as_ref().map(|spool| spool.directory.as_path())
    }

    /// Hold `batches` behind everything already held.
    pub fn push(&mut self, batches: Vec<Records>) -> serde_json::Result<BacklogPush> {
        let mut outcome = BacklogPush::default();
        for (class, records) in batches.into_iter().flat_map(classes) {
            let mut records = records.into_iter().peekable();
            while records.peek().is_some() {
                self.serial += 1;
                let part: Vec<_> = records.by_ref().take(CHUNK_RECORDS).collect();
                let chunk = BacklogChunk::encode(self.serial, class, part.into_iter())?;
                if self.spooling(&chunk)
                    && let Some(spool) = self.spool.as_mut()
                {
                    match spool.append(&chunk) {
                        Ok(()) => continue,
                        Err(error) => outcome.spool_error = Some(error),
                    }
                }

                self.memory_bytes += chunk.bytes();
                self.memory_records += chunk.records;
                self.memory.push_back(chunk);
            }
        }

        self.shed(&mut outcome.dropped);
        Ok(outcome)
    }

    /// Move every memory chunk to the spool so a later process writes them, stopping at the
    /// first that fails.
    ///
    /// They land behind what the spool already holds, which reorders them only relative to
    /// records that spilled while they waited.
    pub fn persist(&mut self) -> io::Result<()> {
        let Some(spool) = self.spool.as_mut() else {
            return Ok(());
        };

        while let Some(chunk) = self.memory.front() {
            spool.append(chunk)?;
            self.memory_bytes -= chunk.bytes();
            self.memory_records -= chunk.records;
            self.memory.pop_front();
        }

        Ok(())
    }

    /// Whether a chunk belongs in the spool, behind segments already there or past the memory
    /// size.
    fn spooling(&self, chunk: &BacklogChunk) -> bool {
        self.spool.as_ref().is_some_and(|spool| {
            !spool.segments.is_empty() || self.memory_bytes + chunk.bytes() > self.limits.memory
        })
    }

    /// Drop the oldest chunk of the cheapest class until memory fits the limit.
    ///
    /// Each drop scans the memory chunks once, which is linear in a count bounded by the limit
    /// over the chunk size and runs only while the spool fails.
    fn shed(&mut self, dropped: &mut [u64; 5]) {
        while self.memory_bytes > self.limits.limit {
            let Some(index) = self
                .memory
                .iter()
                .enumerate()
                .min_by_key(|(index, chunk)| (chunk.class, *index))
                .map(|(index, _)| index)
            else {
                return;
            };
            let Some(chunk) = self.memory.remove(index) else {
                return;
            };

            self.memory_bytes -= chunk.bytes();
            self.memory_records -= chunk.records;
            dropped[chunk.class.index()] += chunk.records;
            self.dropped[chunk.class.index()] += chunk.records;
        }
    }

    /// The oldest held records, or `None` when nothing is held.
    ///
    /// Lines that do not decode are counted and skipped, consuming a head that held nothing
    /// else. A segment that cannot be read is skipped whole and left on disk, reported by
    /// [`Backlog::take_skipped`].
    pub fn head(&mut self) -> io::Result<Option<BacklogHead>> {
        loop {
            if let Some(chunk) = self.memory.front() {
                let (batches, corrupt) = decode(&chunk.lines);
                self.corrupt += corrupt;
                return Ok(Some(BacklogHead {
                    batches,
                    place: BacklogPlace::Memory {
                        serial: chunk.serial,
                    },
                }));
            }

            let Some(spool) = self.spool.as_mut() else {
                return Ok(None);
            };
            let head = match spool.head() {
                Ok(head) => head,
                Err(error) => {
                    spool.skip_head(error);
                    continue;
                }
            };
            let Some((number, lines, end)) = head else {
                return Ok(None);
            };

            let (batches, corrupt) = decode(&lines);
            let records = batches.iter().map(|batch| batch.len() as u64).sum::<u64>() + corrupt;
            self.corrupt += corrupt;
            let place = BacklogPlace::Spool {
                number,
                end,
                records,
            };
            if !batches.is_empty() {
                return Ok(Some(BacklogHead { batches, place }));
            }

            self.consume(place)?;
        }
    }

    /// Release records [`Backlog::head`] returned once the database holds them.
    ///
    /// A place already gone, a memory chunk dropped while its write ran, consumes nothing.
    pub fn consume(&mut self, place: BacklogPlace) -> io::Result<()> {
        match place {
            BacklogPlace::Memory { serial } => {
                if self
                    .memory
                    .front()
                    .is_some_and(|chunk| chunk.serial == serial)
                    && let Some(chunk) = self.memory.pop_front()
                {
                    self.memory_bytes -= chunk.bytes();
                    self.memory_records -= chunk.records;
                }

                Ok(())
            }
            BacklogPlace::Spool {
                number,
                end,
                records,
            } => self
                .spool
                .as_mut()
                .map_or(Ok(()), |spool| spool.consume(number, end, records)),
        }
    }
}

#[cfg(test)]
mod tests {
    use ceres_entities::{Address, Timestamp};
    use chrono::Utc;
    use tempfile::TempDir;
    use uuid::Uuid;

    use super::*;

    fn entries(level: Level, count: usize) -> Records {
        Records::LogEntries(
            (0..count)
                .map(|_| LogEntry {
                    id: Uuid::now_v7(),
                    address: Address::parse("@device").unwrap(),
                    timestamp: Timestamp(Utc::now()),
                    level,
                    content: "text".into(),
                })
                .collect(),
        )
    }

    fn alerts(count: usize) -> Records {
        Records::Alerts(
            (0..count)
                .map(|_| Alert {
                    id: Uuid::now_v7(),
                    address: Address::parse("@device").unwrap(),
                    timestamp: Timestamp(Utc::now()),
                    level: Level::Error,
                    kind: "fault".into(),
                    data: Default::default(),
                })
                .collect(),
        )
    }

    fn limits(memory: u64, limit: u64) -> BacklogLimits {
        BacklogLimits { memory, limit }
    }

    /// Drain every held record, returning each batch's length in drain order.
    fn drain(backlog: &mut Backlog) -> Vec<usize> {
        let mut lengths = Vec::new();
        while let Some(head) = backlog.head().unwrap() {
            lengths.extend(head.batches.iter().map(Records::len));
            backlog.consume(head.place).unwrap();
        }

        lengths
    }

    #[test]
    fn records_wait_in_chunks_and_drain_in_order() {
        let mut backlog = Backlog::new(limits(u64::MAX, u64::MAX), None).unwrap();
        backlog.push(vec![entries(Level::Info, 2500)]).unwrap();
        backlog.push(vec![alerts(3)]).unwrap();

        assert_eq!(backlog.status().records, 2503);
        assert_eq!(drain(&mut backlog), [1000, 1000, 500, 3]);
        assert!(backlog.is_empty());
        assert_eq!(backlog.status().memory_bytes, 0);
    }

    #[test]
    fn records_past_the_memory_size_spill_and_drain_after_memory() {
        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut backlog = Backlog::new(limits(1, u64::MAX), Some(spool.clone())).unwrap();
        backlog.push(vec![alerts(2)]).unwrap();
        backlog.push(vec![entries(Level::Info, 1500)]).unwrap();

        let status = backlog.status();
        assert_eq!(status.records, 1502);
        assert_eq!(status.memory_bytes, 0);
        assert!(status.spool_bytes > 0);
        // A spool head reads up to `CHUNK_RECORDS` lines whatever chunks wrote them.
        assert_eq!(drain(&mut backlog), [2, 998, 502]);
        assert_eq!(fs::read_dir(&spool).unwrap().count(), 0);
    }

    #[test]
    fn a_new_backlog_drains_what_an_earlier_one_spooled() {
        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut earlier = Backlog::new(limits(0, u64::MAX), Some(spool.clone())).unwrap();
        earlier.push(vec![alerts(4)]).unwrap();
        drop(earlier);

        let mut later = Backlog::new(limits(0, u64::MAX), Some(spool)).unwrap();
        assert_eq!(later.status().records, 4);
        assert_eq!(drain(&mut later), [4]);
    }

    #[test]
    fn persisted_records_drain_in_a_later_backlog() {
        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut earlier = Backlog::new(limits(u64::MAX, u64::MAX), Some(spool.clone())).unwrap();
        earlier.push(vec![alerts(3)]).unwrap();
        earlier.persist().unwrap();
        assert_eq!(earlier.status().memory_bytes, 0);
        drop(earlier);

        let mut later = Backlog::new(limits(u64::MAX, u64::MAX), Some(spool)).unwrap();
        assert_eq!(drain(&mut later), [3]);
    }

    #[test]
    fn a_torn_line_is_counted_and_skipped() {
        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut backlog = Backlog::new(limits(0, u64::MAX), Some(spool.clone())).unwrap();
        backlog.push(vec![alerts(1)]).unwrap();
        let segment = fs::read_dir(&spool)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut file = OpenOptions::new().append(true).open(segment).unwrap();
        file.write_all(b"{\"table\":\"alert\",\"rec").unwrap();
        drop(backlog);

        let mut reopened = Backlog::new(limits(0, u64::MAX), Some(spool)).unwrap();
        assert_eq!(drain(&mut reopened), [1]);
        assert_eq!(reopened.status().corrupt, 1);
    }

    #[test]
    fn past_the_limit_the_cheapest_oldest_records_drop() {
        let mut backlog = Backlog::new(limits(0, u64::MAX), None).unwrap();
        backlog.push(vec![alerts(10)]).unwrap();
        backlog.push(vec![entries(Level::Error, 10)]).unwrap();
        backlog.push(vec![entries(Level::Debug, 10)]).unwrap();
        let held = backlog.status().memory_bytes;
        backlog.set_limits(limits(0, held - 1));

        let outcome = backlog.push(vec![entries(Level::Debug, 1)]).unwrap();

        let quiet = BacklogClass::QuietLogs.index();
        assert_eq!(outcome.dropped[quiet], 10);
        assert_eq!(backlog.status().records, 21);
        assert_eq!(drain(&mut backlog), [10, 10, 1]);
    }

    #[cfg(unix)]
    #[test]
    fn an_unreadable_segment_is_skipped_and_kept() {
        use std::os::unix::fs::PermissionsExt;

        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut earlier = Backlog::new(limits(0, u64::MAX), Some(spool.clone())).unwrap();
        earlier.push(vec![alerts(1)]).unwrap();
        drop(earlier);
        let segment = fs::read_dir(&spool)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        fs::set_permissions(&segment, fs::Permissions::from_mode(0o000)).unwrap();

        let mut later = Backlog::new(limits(0, u64::MAX), Some(spool)).unwrap();
        later.push(vec![alerts(2)]).unwrap();

        assert_eq!(drain(&mut later), [2]);
        assert_eq!(later.status().unreadable, 1);
        assert_eq!(later.take_skipped().len(), 1);
        assert!(segment.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_segment_unreadable_while_draining_is_skipped() {
        use std::os::unix::fs::PermissionsExt;

        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        let mut backlog = Backlog::new(limits(0, u64::MAX), Some(spool.clone())).unwrap();
        backlog.push(vec![alerts(1)]).unwrap();
        let segment = fs::read_dir(&spool)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        fs::set_permissions(&segment, fs::Permissions::from_mode(0o000)).unwrap();

        assert!(backlog.head().unwrap().is_none());
        assert_eq!(backlog.status().unreadable, 1);
        assert!(segment.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_spool_keeps_records_in_memory() {
        use std::os::unix::fs::PermissionsExt;

        let directory = TempDir::new().unwrap();
        let spool = directory.path().join("backlog");
        fs::create_dir(&spool).unwrap();
        fs::set_permissions(&spool, fs::Permissions::from_mode(0o500)).unwrap();
        let mut backlog = Backlog::new(limits(0, u64::MAX), Some(spool)).unwrap();

        let outcome = backlog.push(vec![alerts(2)]).unwrap();

        assert!(outcome.spool_error.is_some());
        assert_eq!(backlog.status().records, 2);
        assert!(backlog.status().memory_bytes > 0);
    }

    #[test]
    fn a_chunk_dropped_while_written_consumes_nothing_else() {
        let mut backlog = Backlog::new(limits(0, u64::MAX), None).unwrap();
        backlog.push(vec![entries(Level::Info, 1)]).unwrap();
        let head = backlog.head().unwrap().unwrap();
        backlog.set_limits(limits(0, 0));
        backlog.push(vec![alerts(1)]).unwrap();
        backlog.set_limits(limits(0, u64::MAX));
        backlog.push(vec![alerts(1)]).unwrap();

        backlog.consume(head.place).unwrap();

        assert_eq!(backlog.status().records, 1);
    }
}

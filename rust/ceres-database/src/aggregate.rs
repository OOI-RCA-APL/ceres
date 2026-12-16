//! Aggregates of stored records: totals per calendar bucket and dimension over a window.
//!
//! Whole hours come from the `record_counts` rollup when the predicate is one the rollup keys,
//! and otherwise from [`AggregateCache`], which keeps each hour's totals under the hour's
//! `record_hours` generation. The partial hour at either end of the window always comes from
//! the records themselves, so every answer is exact.

use std::collections::BTreeMap;
use std::sync::Mutex;

use ceres_entities::{
    FieldStatistics, RecordAggregate, RecordAggregateBucket, RecordAggregateRequest,
    RecordCountBucket, RecordDimension, RecordTotals,
};
use chrono::{DateTime, Datelike, Months, SecondsFormat, TimeDelta, TimeZone, Utc};
use hashlink::LruCache;

use crate::SqlDialect;
use crate::dynamic::{Cell, Row};
use crate::filter::{RecordFilter, parse_duration, parse_timestamp};
use crate::records::{CountedTime, RecordTable, bucket_start_sql, hour_literal, hour_start};
use crate::store::{Error, RecordStore};

/// How many distinct predicates the cache keeps hours for.
const CACHED_PREDICATES: usize = 64;

/// How many hours one predicate keeps, about thirteen months, the oldest dropped first.
const CACHED_HOURS: usize = 24 * 400;

/// The filter keys that set an aggregate's window rather than pick its records.
const WINDOW_KEYS: [&str; 3] = ["after", "before", "timespan"];

/// An aggregate query with its window resolved against one clock reading.
#[derive(Clone, Debug)]
pub(crate) struct AggregateQuery {
    table: RecordTable,
    after: Option<DateTime<Utc>>,
    before: DateTime<Utc>,
    /// The filter pairs that pick records, window keys removed, sorted so one predicate has
    /// one cache key.
    predicate: Vec<(String, String)>,
    request: RecordAggregateRequest,
}

impl AggregateQuery {
    /// Resolve `pairs` against `now`, an absent `before` meaning `now` and a `timespan`
    /// counting back from `before` unless `after` anchors it.
    pub fn parse(
        table: RecordTable,
        pairs: &[(String, String)],
        request: RecordAggregateRequest,
        now: DateTime<Utc>,
    ) -> Result<Self, Error> {
        let refused = || Error::Unsupported;
        let window = |key: &str| {
            pairs
                .iter()
                .find(|(name, _)| name == key)
                .map(|(_, value)| value)
        };
        let moment = |key: &str| {
            window(key)
                .map(|value| parse_timestamp(value).map(|naive| naive.and_utc()))
                .transpose()
                .map_err(|_| refused())
        };
        let timespan = window("timespan")
            .map(|value| parse_duration(value))
            .transpose()
            .map_err(|_| refused())?;
        let mut after = moment("after")?;
        let mut before = moment("before")?;
        if let Some(timespan) = timespan {
            match (after, before) {
                (Some(after), None) => before = Some(after + timespan),
                (None, _) => after = Some(before.unwrap_or(now) - timespan),
                (Some(_), Some(_)) => {}
            }
        }

        let before = before.unwrap_or(now);
        let unordered = pairs
            .iter()
            .any(|(key, _)| RecordAggregateRequest::UNORDERED_KEYS.contains(&key.as_str()));
        let foreign = request
            .by
            .iter()
            .any(|dimension| !RecordDimension::of_table(table.name()).contains(dimension));
        let field = match &request.field {
            Some(field) => {
                table == RecordTable::Particles
                    && RecordAggregateRequest::field_path(field).is_some()
            }
            None => true,
        };
        if unordered || foreign || !field {
            return Err(refused());
        }

        let mut predicate: Vec<(String, String)> = pairs
            .iter()
            .filter(|(key, _)| !WINDOW_KEYS.contains(&key.as_str()))
            .cloned()
            .collect();
        predicate.sort();
        Ok(Self {
            table,
            after,
            before,
            predicate,
            request,
        })
    }

    /// Whether the rollup answers this query's whole hours: no field, and nothing in the
    /// predicate but an address and the rollup's own dimensions, each once.
    fn rolls_up(&self) -> bool {
        let keyed = |key: &str| {
            key == "address"
                || RecordDimension::parse(key).is_some_and(|dimension| {
                    RecordDimension::of_table(self.table.name()).contains(&dimension)
                })
        };
        let mut keys: Vec<&str> = self.predicate.iter().map(|(key, _)| key.as_str()).collect();
        keys.dedup();
        self.request.field.is_none()
            && keys.len() == self.predicate.len()
            && keys.into_iter().all(keyed)
    }

    /// A filter of the predicate's records from `after`, included, up to `before`, excluded.
    fn window_filter(
        &self,
        after: Option<DateTime<Utc>>,
        before: DateTime<Utc>,
    ) -> Result<RecordFilter, Error> {
        let moment = |moment: DateTime<Utc>| moment.to_rfc3339_opts(SecondsFormat::Micros, true);
        let mut pairs = self.predicate.clone();
        pairs.extend(after.map(|after| ("after".to_string(), moment(after))));
        pairs.push(("before".to_string(), moment(before)));
        // The same keys already parsed in the whole query, so a refusal here is a bug.
        RecordFilter::parse(self.table, &pairs).map_err(|_| Error::Unsupported)
    }

    fn cache_key(&self) -> CacheKey {
        CacheKey {
            table: self.table,
            predicate: self.predicate.clone(),
            by: self.request.by.clone(),
            field: self.request.field.clone(),
        }
    }
}

/// The totals of one UTC hour, or of the part of it inside a window, for one dimension key.
#[derive(Clone, Debug, PartialEq)]
struct HourTotals {
    /// The hour's start, as the ISO 8601 text every backend's hour expression answers.
    hour: String,
    key: Vec<Option<String>>,
    totals: RecordTotals,
}

/// The hours of one predicate, each under the generation its totals were read at.
type CachedHours = BTreeMap<String, (i64, Vec<HourTotals>)>;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct CacheKey {
    table: RecordTable,
    predicate: Vec<(String, String)>,
    by: Vec<RecordDimension>,
    field: Option<String>,
}

/// Per-hour totals of the predicates the rollup cannot answer, kept under each hour's
/// `record_hours` generation.
///
/// An hour's totals stand while its generation does, since every insert, update and delete
/// touching the hour moves it, in any process. Correctness never rests on age.
pub(crate) struct AggregateCache {
    entries: Mutex<LruCache<CacheKey, CachedHours>>,
}

impl Default for AggregateCache {
    fn default() -> Self {
        Self {
            entries: Mutex::new(LruCache::new(CACHED_PREDICATES)),
        }
    }
}

impl AggregateCache {
    /// The cached totals of every hour in `generations` still at its generation, and the
    /// hours that need reading.
    fn split(
        &self,
        key: &CacheKey,
        generations: &BTreeMap<String, i64>,
    ) -> (Vec<HourTotals>, Vec<String>) {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        let cached = entries.get(key);
        let mut found = Vec::new();
        let mut stale = Vec::new();
        for (hour, generation) in generations {
            match cached.and_then(|hours| hours.get(hour)) {
                Some((held, totals)) if held == generation => found.extend(totals.iter().cloned()),
                _ => stale.push(hour.clone()),
            }
        }

        (found, stale)
    }

    /// Keep each `(hour, generation, totals)` of `kept`, dropping the predicate's oldest hours
    /// past the bound.
    fn keep(&self, key: &CacheKey, kept: impl IntoIterator<Item = (String, i64, Vec<HourTotals>)>) {
        let mut entries = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        if entries.get(key).is_none() {
            entries.insert(key.clone(), BTreeMap::new());
        }

        let Some(hours) = entries.get_mut(key) else {
            return;
        };

        for (hour, generation, totals) in kept {
            hours.insert(hour, (generation, totals));
        }

        while hours.len() > CACHED_HOURS {
            hours.pop_first();
        }
    }
}

impl RecordStore {
    /// Aggregate the records `pairs` select per `request`, the window resolved against `now`.
    pub async fn aggregate(
        &self,
        table: RecordTable,
        pairs: &[(String, String)],
        request: RecordAggregateRequest,
        now: DateTime<Utc>,
    ) -> Result<RecordAggregate, Error> {
        let query = AggregateQuery::parse(table, pairs, request, now)?;
        let first = query.after.map(hour_ceiling);
        let last = hour_start(query.before);
        let mut hours = Vec::new();
        if first.is_some_and(|first| first >= last) {
            hours.extend(self.scan_hours(&query, query.after, query.before).await?);
        } else {
            if let (Some(after), Some(first)) = (query.after, first)
                && after < first
            {
                hours.extend(self.scan_hours(&query, Some(after), first).await?);
            }

            if last < query.before {
                hours.extend(self.scan_hours(&query, Some(last), query.before).await?);
            }

            if query.rolls_up() {
                hours.extend(self.rolled_hours(&query, first, last).await?);
            } else {
                hours.extend(self.cached_hours(&query, first, last).await?);
            }
        }

        Ok(fold(&query, hours))
    }

    /// The totals of `query`'s records from `after` up to `before`, per hour, read from the
    /// records.
    async fn scan_hours(
        &self,
        query: &AggregateQuery,
        after: Option<DateTime<Utc>>,
        before: DateTime<Utc>,
    ) -> Result<Vec<HourTotals>, Error> {
        let dialect = self.dialect();
        let filter = query.window_filter(after, before)?;
        let conditions = filter
            .where_sql(dialect, None)
            .map_or_else(String::new, |sql| format!(" WHERE {sql}"));
        let keys: String = query
            .request
            .by
            .iter()
            .map(|dimension| match dimension {
                RecordDimension::Connection => {
                    ", COALESCE(connection, '') AS connection".to_string()
                }
                other => format!(", {}", other.column()),
            })
            .collect();
        let bytes = match (query.table, dialect) {
            (RecordTable::Messages, SqlDialect::Postgres) => "octet_length(data)",
            (RecordTable::Messages, SqlDialect::SqliteText) => "length(data)",
            _ => "0",
        };
        let field = query
            .request
            .field
            .as_deref()
            .and_then(RecordAggregateRequest::field_path)
            .map(|path| {
                let value = number_sql(&path, dialect);
                format!(
                    ", COUNT({value}) AS field_count, SUM({value}) AS field_sum, \
                     MIN({value}) AS field_minimum, MAX({value}) AS field_maximum"
                )
            })
            .unwrap_or_default();
        let sql = format!(
            "SELECT {hour} AS hour{keys}, COUNT(*) AS count, CAST(SUM({bytes}) AS BIGINT) AS bytes\
             {field} FROM {name}{conditions} GROUP BY {grouped}",
            hour = bucket_start_sql(RecordCountBucket::Hour, dialect, CountedTime::Timestamp),
            name = query.table.name(),
            grouped = grouped(query.request.by.len()),
        );
        let rows = self.fetch_dynamic(None, &sql, Vec::new()).await?;
        rows.iter().map(|row| decode_hour(query, row)).collect()
    }

    /// The rollup's totals of `query` per whole hour from `first` up to `last`.
    async fn rolled_hours(
        &self,
        query: &AggregateQuery,
        first: Option<DateTime<Utc>>,
        last: DateTime<Utc>,
    ) -> Result<Vec<HourTotals>, Error> {
        let dialect = self.dialect();
        let mut conditions = vec![format!("table_name = '{}'", query.table.name())];
        conditions.extend(first.map(|first| format!("hour >= {}", hour_literal(first, dialect))));
        conditions.push(format!("hour < {}", hour_literal(last, dialect)));
        if !query.predicate.is_empty() {
            let filter = RecordFilter::parse(query.table, &query.predicate)
                .map_err(|_| Error::Unsupported)?;
            conditions.extend(filter.where_sql(dialect, None));
        }

        let keys: String = query
            .request
            .by
            .iter()
            .map(|dimension| format!(", {}", dimension.column()))
            .collect();
        let sql = format!(
            "SELECT {hour} AS hour{keys}, CAST(SUM(count) AS BIGINT) AS count, \
             CAST(SUM(bytes) AS BIGINT) AS bytes FROM record_counts WHERE {conditions} \
             GROUP BY {grouped}",
            hour = bucket_start_sql(RecordCountBucket::Hour, dialect, CountedTime::Hour),
            conditions = conditions.join(" AND "),
            grouped = grouped(query.request.by.len()),
        );
        let rows = self.fetch_dynamic(None, &sql, Vec::new()).await?;
        rows.iter().map(|row| decode_hour(query, row)).collect()
    }

    /// The totals of `query` per whole hour from `first` up to `last`, from the cache where an
    /// hour's generation still holds and from the records where it moved.
    ///
    /// A recount stands in the cache only when the generations read around it agree, so a
    /// write landing during the recount leaves the hour to be read again next time.
    async fn cached_hours(
        &self,
        query: &AggregateQuery,
        first: Option<DateTime<Utc>>,
        last: DateTime<Utc>,
    ) -> Result<Vec<HourTotals>, Error> {
        let key = query.cache_key();
        let generations = self.generations(query.table, first, last).await?;
        let (mut found, stale) = self.aggregates.split(&key, &generations);
        let (Some(oldest), Some(newest)) = (stale.first(), stale.last()) else {
            return Ok(found);
        };

        let oldest = parse_hour(oldest)?;
        let newest = parse_hour(newest)? + TimeDelta::hours(1);
        let mut recounted = BTreeMap::<String, Vec<HourTotals>>::new();
        for totals in self.scan_hours(query, Some(oldest), newest).await? {
            recounted
                .entry(totals.hour.clone())
                .or_default()
                .push(totals);
        }

        let settled = self.generations(query.table, Some(oldest), newest).await?;
        let mut kept = Vec::new();
        for hour in stale {
            let totals = recounted.remove(&hour).unwrap_or_default();
            if let (Some(read), Some(now)) = (generations.get(&hour), settled.get(&hour))
                && read == now
            {
                kept.push((hour, *now, totals.clone()));
            }

            found.extend(totals);
        }

        self.aggregates.keep(&key, kept);
        Ok(found)
    }

    /// The generation of every hour of `table` from `first` up to `last` that ever held a
    /// record.
    async fn generations(
        &self,
        table: RecordTable,
        first: Option<DateTime<Utc>>,
        last: DateTime<Utc>,
    ) -> Result<BTreeMap<String, i64>, Error> {
        let dialect = self.dialect();
        let mut conditions = vec![format!("table_name = '{}'", table.name())];
        conditions.extend(first.map(|first| format!("hour >= {}", hour_literal(first, dialect))));
        conditions.push(format!("hour < {}", hour_literal(last, dialect)));
        let sql = format!(
            "SELECT {hour} AS hour, generation FROM record_hours WHERE {conditions}",
            hour = bucket_start_sql(RecordCountBucket::Hour, dialect, CountedTime::Hour),
            conditions = conditions.join(" AND "),
        );
        let rows = self.fetch_dynamic(None, &sql, Vec::new()).await?;
        rows.iter()
            .map(|row| match (cell(row, "hour"), cell(row, "generation")) {
                (Some(Cell::Text(hour)), Some(Cell::Integer(generation))) => {
                    Ok((hour.clone(), *generation))
                }
                _ => Err(Error::Decode(format!("an hour row reads {row:?}"))),
            })
            .collect()
    }
}

/// The SQL that reads a particle data field as a floating-point number, null unless the field
/// holds a JSON number.
fn number_sql(path: &[&str], dialect: SqlDialect) -> String {
    match dialect {
        SqlDialect::Postgres => {
            let path = path.join(",");
            format!(
                "CASE WHEN json_typeof(data #> '{{{path}}}') = 'number' \
                 THEN (data #>> '{{{path}}}')::double precision END"
            )
        }
        SqlDialect::SqliteText => {
            let path = format!("$.{}", path.join("."));
            format!(
                "CASE WHEN json_type(data, '{path}') IN ('integer', 'real') \
                 THEN CAST(json_extract(data, '{path}') AS REAL) END"
            )
        }
    }
}

/// The `GROUP BY` positions of the hour and `keys` dimension columns.
fn grouped(keys: usize) -> String {
    (1..=keys + 1)
        .map(|position| position.to_string())
        .collect::<Vec<_>>()
        .join(", ")
}

fn cell<'row>(row: &'row Row, name: &str) -> Option<&'row Cell> {
    row.iter()
        .find(|(column, _)| column == name)
        .map(|(_, cell)| cell)
}

/// Decode one hour row of a scan or of the rollup.
fn decode_hour(query: &AggregateQuery, row: &Row) -> Result<HourTotals, Error> {
    let malformed = || Error::Decode(format!("an aggregate row reads {row:?}"));
    let integer = |name: &str| match cell(row, name) {
        Some(Cell::Integer(value)) => u64::try_from(*value).ok(),
        Some(Cell::Null) => Some(0),
        _ => None,
    };
    let float = |name: &str| match cell(row, name) {
        Some(Cell::Float(value)) => Some(*value),
        Some(Cell::Integer(value)) => Some(*value as f64),
        _ => None,
    };
    let Some(Cell::Text(hour)) = cell(row, "hour") else {
        return Err(malformed());
    };

    let key = query
        .request
        .by
        .iter()
        .map(|dimension| match cell(row, dimension.column()) {
            Some(Cell::Text(value)) if !value.is_empty() => Ok(Some(value.clone())),
            Some(Cell::Text(_) | Cell::Null) => Ok(None),
            _ => Err(malformed()),
        })
        .collect::<Result<_, _>>()?;
    let field = query.request.field.as_ref().map(|_| FieldStatistics {
        count: integer("field_count").unwrap_or(0),
        sum: float("field_sum").unwrap_or(0.0),
        minimum: float("field_minimum"),
        maximum: float("field_maximum"),
    });
    Ok(HourTotals {
        hour: hour.clone(),
        key,
        totals: RecordTotals {
            count: integer("count").ok_or_else(malformed)?,
            bytes: (query.table == RecordTable::Messages)
                .then(|| integer("bytes").ok_or_else(malformed))
                .transpose()?,
            field,
        },
    })
}

/// Fold hour totals into the query's calendar buckets, clipped to its window.
fn fold(query: &AggregateQuery, hours: Vec<HourTotals>) -> RecordAggregate {
    let text = |moment: DateTime<Utc>| moment.to_rfc3339_opts(SecondsFormat::AutoSi, true);
    let mut buckets = BTreeMap::<(DateTime<Utc>, Vec<Option<String>>), RecordTotals>::new();
    let mut earliest: Option<DateTime<Utc>> = None;
    let mut total = RecordTotals {
        bytes: (query.table == RecordTable::Messages).then_some(0),
        field: query
            .request
            .field
            .as_ref()
            .map(|_| FieldStatistics::default()),
        ..RecordTotals::default()
    };
    for hour in hours {
        let Ok(start) = parse_hour(&hour.hour) else {
            continue;
        };

        total.absorb(&hour.totals);
        earliest = Some(earliest.map_or(start, |earliest| earliest.min(start)));
        // Without `every` the whole window is one bucket, keyed here by the earliest moment.
        let start = query
            .request
            .every
            .map_or(DateTime::<Utc>::MIN_UTC, |every| bucket_start(start, every));
        buckets
            .entry((start, hour.key))
            .or_default()
            .absorb(&hour.totals);
    }

    let keyed = !query.request.by.is_empty();
    let buckets = buckets
        .into_iter()
        .filter(|(_, totals)| totals.count > 0)
        .map(|((start, key), totals)| {
            let (start, end) = match query.request.every {
                Some(every) => (
                    query.after.map_or(start, |after| start.max(after)),
                    bucket_end(start, every).min(query.before),
                ),
                None => (
                    query.after.or(earliest).unwrap_or(query.before),
                    query.before,
                ),
            };
            RecordAggregateBucket {
                start: text(start),
                end: text(end),
                key: keyed.then(|| query.request.by.iter().copied().zip(key).collect()),
                totals,
            }
        })
        .collect();
    RecordAggregate {
        after: query.after.map(text),
        before: text(query.before),
        every: query.request.every,
        buckets,
        total,
    }
}

fn parse_hour(hour: &str) -> Result<DateTime<Utc>, Error> {
    DateTime::parse_from_rfc3339(hour)
        .map(|hour| hour.with_timezone(&Utc))
        .map_err(|_| Error::Decode(format!("{hour:?} is not an hour")))
}

/// The start of the first whole UTC hour at or after `moment`.
fn hour_ceiling(moment: DateTime<Utc>) -> DateTime<Utc> {
    let start = hour_start(moment);
    if start == moment {
        start
    } else {
        start + TimeDelta::hours(1)
    }
}

/// The start of the `every` bucket the hour starting at `hour` falls in.
fn bucket_start(hour: DateTime<Utc>, every: RecordCountBucket) -> DateTime<Utc> {
    let midnight = |day: u32| {
        Utc.with_ymd_and_hms(hour.year(), hour.month(), day, 0, 0, 0)
            .single()
            .unwrap_or(hour)
    };
    match every {
        RecordCountBucket::Hour => hour,
        RecordCountBucket::Day => midnight(hour.day()),
        RecordCountBucket::Month => midnight(1),
    }
}

/// The end of the `every` bucket starting at `start`.
fn bucket_end(start: DateTime<Utc>, every: RecordCountBucket) -> DateTime<Utc> {
    match every {
        RecordCountBucket::Hour => start + TimeDelta::hours(1),
        RecordCountBucket::Day => start + TimeDelta::days(1),
        RecordCountBucket::Month => start
            .checked_add_months(Months::new(1))
            .unwrap_or(start + TimeDelta::days(31)),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use tokio::sync::MutexGuard;

    use super::*;
    use crate::migrations::{SilentReporter, all, migrate};

    /// A row of the message fixture: ID number, address, UTC time, connection, direction and
    /// payload in hex.
    type MessageRow<'row> = (
        u32,
        &'row str,
        &'row str,
        Option<&'row str>,
        &'row str,
        &'row str,
    );

    const MESSAGES: [MessageRow; 5] = [
        (
            1,
            "@a",
            "2026-12-01 09:59:59.999999",
            Some("x"),
            "receive",
            "616263",
        ),
        (
            2,
            "@a",
            "2026-12-01 10:00:00.000000",
            Some("x"),
            "receive",
            "6465",
        ),
        (3, "@a", "2026-12-01 10:30:00.000000", None, "send", "66"),
        (
            4,
            "@b",
            "2026-12-01 11:15:00.000000",
            Some("y"),
            "receive",
            "6768696a",
        ),
        (
            5,
            "@a",
            "2026-12-02 00:10:00.000000",
            Some("x"),
            "receive",
            "6b",
        ),
    ];

    /// A row of the particle fixture: ID number, UTC time and data.
    const PARTICLES: [(u32, &str, &str); 4] = [
        (1, "2026-12-01 10:00:00.000000", r#"{"value": 1.5}"#),
        (2, "2026-12-01 10:10:00.000000", r#"{"value": 3}"#),
        (3, "2026-12-01 11:20:00.000000", r#"{"value": "x"}"#),
        (4, "2026-12-01 12:00:00.000000", "{}"),
    ];

    /// The UUID text of fixture record `number`.
    fn id(number: u32) -> String {
        format!("'00000000-0000-0000-0000-{number:012}'")
    }

    /// A UTC time literal, which PostgreSQL would otherwise read in the session's zone.
    fn moment(dialect: SqlDialect, time: &str) -> String {
        match dialect {
            SqlDialect::SqliteText => format!("'{time}'"),
            SqlDialect::Postgres => format!("'{time}+00'"),
        }
    }

    fn insert_messages(dialect: SqlDialect, rows: &[MessageRow]) -> String {
        let values: Vec<String> = rows
            .iter()
            .map(|(number, address, time, connection, direction, payload)| {
                let payload = match dialect {
                    SqlDialect::SqliteText => format!("X'{payload}'"),
                    SqlDialect::Postgres => format!("'\\x{payload}'::bytea"),
                };
                let connection = connection.map_or("NULL".to_string(), |name| format!("'{name}'"));
                format!(
                    "({}, '{address}', {}, {connection}, '{direction}', {payload})",
                    id(*number),
                    moment(dialect, time),
                )
            })
            .collect();
        format!(
            "INSERT INTO messages (id, address, timestamp, connection, direction, data) VALUES {}",
            values.join(", ")
        )
    }

    fn insert_particles(dialect: SqlDialect) -> String {
        let values: Vec<String> = PARTICLES
            .iter()
            .map(|(number, time, data)| {
                format!(
                    "({}, '@a', {}, 'reading', '{data}')",
                    id(*number),
                    moment(dialect, time),
                )
            })
            .collect();
        format!(
            "INSERT INTO particles (id, address, timestamp, type, data) VALUES {}",
            values.join(", ")
        )
    }

    async fn sqlite(directory: &std::path::Path) -> RecordStore {
        let path = directory.join("records.sqlite");
        let store = RecordStore::sqlite_writable(
            path.to_str().unwrap(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
        )
        .unwrap();
        seeded(store).await
    }

    async fn turso(directory: &std::path::Path) -> RecordStore {
        let path = directory.join("records.turso");
        let store = RecordStore::turso(
            path.to_str().unwrap(),
            false,
            Vec::new(),
            Vec::new(),
            Vec::new(),
        );
        seeded(store).await
    }

    /// One test at a time on the scratch database, which every PostgreSQL test shares.
    /// Each takes its turn once, before its first store.
    pub(crate) async fn postgres_turn() -> MutexGuard<'static, ()> {
        // The cache's `std::sync::Mutex` holds the plain name in this module.
        static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        TURN.lock().await
    }

    /// A store over the scratch database `CERES_TEST_POSTGRES` names on the local server.
    pub(crate) fn postgres() -> RecordStore {
        let database = std::env::var("CERES_TEST_POSTGRES")
            .expect("CERES_TEST_POSTGRES names a scratch database");
        let user = std::env::var("USER").unwrap();
        RecordStore::postgres(
            "localhost",
            None,
            &database,
            &user,
            None,
            Vec::new(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
        )
        .unwrap()
    }

    async fn seeded(store: RecordStore) -> RecordStore {
        migrate(&store, all(), &mut SilentReporter).await.unwrap();
        let dialect = store.dialect();
        store
            .execute_script(&insert_messages(dialect, &MESSAGES))
            .await
            .unwrap();
        store
            .execute_script(&insert_particles(dialect))
            .await
            .unwrap();
        store
    }

    fn pairs(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect()
    }

    fn request(every: Option<RecordCountBucket>, by: &[RecordDimension]) -> RecordAggregateRequest {
        RecordAggregateRequest {
            every,
            by: by.to_vec(),
            field: None,
        }
    }

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 3, 0, 0, 0).unwrap()
    }

    /// Each bucket as `start end key count bytes`, for comparing whole answers in one line each.
    fn lines(aggregate: &RecordAggregate) -> Vec<String> {
        aggregate
            .buckets
            .iter()
            .map(|bucket| {
                let key: Vec<String> = bucket
                    .key
                    .iter()
                    .flatten()
                    .map(|(_, value)| value.clone().unwrap_or_else(|| "-".to_string()))
                    .collect();
                format!(
                    "{} {} {} {} {:?}",
                    bucket.start,
                    bucket.end,
                    key.join(","),
                    bucket.totals.count,
                    bucket.totals.bytes,
                )
            })
            .collect()
    }

    async fn rollup_buckets_split_and_clip(store: RecordStore) {
        let window = pairs(&[
            ("address", "@a"),
            ("after", "2026-12-01T09:30:00Z"),
            ("before", "2026-12-02T00:20:00Z"),
        ]);
        let request = request(Some(RecordCountBucket::Hour), &[RecordDimension::Direction]);
        let aggregate = store
            .aggregate(RecordTable::Messages, &window, request, now())
            .await
            .unwrap();
        assert_eq!(
            lines(&aggregate),
            [
                "2026-12-01T09:30:00Z 2026-12-01T10:00:00Z receive 1 Some(3)",
                "2026-12-01T10:00:00Z 2026-12-01T11:00:00Z receive 1 Some(2)",
                "2026-12-01T10:00:00Z 2026-12-01T11:00:00Z send 1 Some(1)",
                "2026-12-02T00:00:00Z 2026-12-02T00:20:00Z receive 1 Some(1)",
            ],
        );
        assert_eq!((aggregate.total.count, aggregate.total.bytes), (4, Some(7)));
    }

    /// A payload prefix is no rollup key, so its whole hours go through the cache, which must
    /// follow a late insert, a delete and an update moving a record between hours.
    async fn cached_hours_follow_every_change(store: RecordStore) {
        let window = pairs(&[("prefix", "d"), ("after", "2026-12-01T00:00:00Z")]);
        let daily = || request(Some(RecordCountBucket::Day), &[]);
        let count = async |store: &RecordStore| {
            let aggregate = store
                .aggregate(RecordTable::Messages, &window, daily(), now())
                .await
                .unwrap();
            lines(&aggregate)
        };
        let day = |count: u64, bytes: u64| {
            vec![format!(
                "2026-12-01T00:00:00Z 2026-12-02T00:00:00Z  {count} Some({bytes})"
            )]
        };
        assert_eq!(count(&store).await, day(1, 2));
        assert_eq!(count(&store).await, day(1, 2));

        let dialect = store.dialect();
        let late = (
            6,
            "@a",
            "2026-12-01 10:45:00.000000",
            None,
            "send",
            "647a7a",
        );
        store
            .execute_script(&insert_messages(dialect, &[late]))
            .await
            .unwrap();
        assert_eq!(count(&store).await, day(2, 5));

        store
            .execute_script(&format!("DELETE FROM messages WHERE id = {}", id(2)))
            .await
            .unwrap();
        assert_eq!(count(&store).await, day(1, 3));

        store
            .execute_script(&format!(
                "UPDATE messages SET timestamp = {} WHERE id = {}",
                moment(dialect, "2026-12-02 03:00:00.000000"),
                id(6),
            ))
            .await
            .unwrap();
        assert_eq!(
            count(&store).await,
            vec!["2026-12-02T00:00:00Z 2026-12-03T00:00:00Z  1 Some(3)".to_string()],
        );
    }

    async fn field_statistics_count_numbers_only(store: RecordStore) {
        let window = pairs(&[("after", "2026-12-01T00:00:00Z")]);
        let request = RecordAggregateRequest {
            field: Some("value".to_string()),
            ..RecordAggregateRequest::default()
        };
        let aggregate = store
            .aggregate(RecordTable::Particles, &window, request, now())
            .await
            .unwrap();
        assert_eq!(aggregate.total.count, 4);
        assert_eq!(
            aggregate.total.field,
            Some(FieldStatistics {
                count: 2,
                sum: 4.5,
                minimum: Some(1.5),
                maximum: Some(3.0),
            }),
        );
    }

    #[tokio::test]
    async fn rollup_buckets_split_and_clip_on_sqlite() {
        let directory = tempfile::tempdir().unwrap();
        rollup_buckets_split_and_clip(sqlite(directory.path()).await).await;
    }

    #[tokio::test]
    async fn rollup_buckets_split_and_clip_on_turso() {
        let directory = tempfile::tempdir().unwrap();
        rollup_buckets_split_and_clip(turso(directory.path()).await).await;
    }

    #[tokio::test]
    async fn cached_hours_follow_every_change_on_sqlite() {
        let directory = tempfile::tempdir().unwrap();
        cached_hours_follow_every_change(sqlite(directory.path()).await).await;
    }

    #[tokio::test]
    async fn cached_hours_follow_every_change_on_turso() {
        let directory = tempfile::tempdir().unwrap();
        cached_hours_follow_every_change(turso(directory.path()).await).await;
    }

    #[tokio::test]
    async fn field_statistics_count_numbers_only_on_sqlite() {
        let directory = tempfile::tempdir().unwrap();
        field_statistics_count_numbers_only(sqlite(directory.path()).await).await;
    }

    #[tokio::test]
    async fn field_statistics_count_numbers_only_on_turso() {
        let directory = tempfile::tempdir().unwrap();
        field_statistics_count_numbers_only(turso(directory.path()).await).await;
    }

    /// Run with `CERES_TEST_POSTGRES=<scratch database> cargo test -- --ignored`.
    #[tokio::test]
    #[ignore = "needs a scratch PostgreSQL database named by CERES_TEST_POSTGRES"]
    async fn every_aggregate_path_on_postgres() {
        let _turn = postgres_turn().await;
        rollup_buckets_split_and_clip(postgres_reseeded().await).await;
        cached_hours_follow_every_change(postgres_reseeded().await).await;
        field_statistics_count_numbers_only(postgres_reseeded().await).await;
    }

    /// The scratch database emptied of records and seeded again, its migrations kept.
    async fn postgres_reseeded() -> RecordStore {
        let store = postgres();
        migrate(&store, all(), &mut SilentReporter).await.unwrap();
        store
            .execute_script("DELETE FROM messages; DELETE FROM particles")
            .await
            .unwrap();
        seeded(store).await
    }
}

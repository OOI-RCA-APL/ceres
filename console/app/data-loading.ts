import type { MaybeRefOrGetter } from 'vue'
import { computed, toValue } from 'vue'

import type { Address, AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import type { ComponentMetricsHistory, ComponentMetricsReading } from '@/api/component-metrics'
import { useEngine } from '@/api/engine'
import type {
  EngineMetrics,
  EngineMetricsHistory,
  EngineMetricsSummary,
} from '@/api/engine-metrics'
import type { RecordAggregate, RecordCountBucket } from '@/api/records'
import type {
  ComponentDataSource,
  DataCapabilities,
  DataStatistic,
  EngineDataSource,
  RecordsDataSource,
} from '@/data-sources'
import { compileQuery } from '@/filters/compile'
import type { CompiledFilter } from '@/filters/compile'
import { type StatisticsSpan, statisticsSpanStart } from '@/statistics-span'
import { duration, utc } from '@/time'
import type { TimeBounds, TimeRange } from '@/time-range'

/** One interval of a source's values, or an instant where `start` and `end` agree. */
export type DataPoint = {
  /** Milliseconds since the epoch, inclusive. */
  start: number
  /** Milliseconds since the epoch, exclusive. */
  end: number
  value: number
  /** How many measurements `value` averages, which weighs it in a mean over several points. */
  weight: number
  /** The largest measurement within the interval, where the source keeps one. */
  maximum?: number
  /** The smallest measurement within the interval, where the source keeps one. */
  minimum?: number
  /** A ratio's two totals, which combine across intervals where the ratio itself cannot. */
  parts?: { numerator: number; denominator: number }
}

/** A source's values over a span, oldest first. */
export type DataSeries = {
  points: DataPoint[]
  /** Whether what was read holds the source at all. A disk, a table or a database server the
  engine does not measure has no values, which differs from values of zero. */
  available: boolean
  /** The newest measurement's time, `null` when none was read. */
  observedAt: number | null
}

/** The span `series` covers, `null` when it holds no points. */
export function dataCoverage(series: DataSeries): TimeBounds | null {
  const first = series.points[0]
  const last = series.points.at(-1)
  return first == null || last == null ? null : { start: first.start, end: last.end }
}

const fallbackPeriod = duration(1, 'minute').asMilliseconds()

/** The length of the periods `starts` begin, taken as the smallest gap between two, since a
period with nothing in it leaves a wider one. */
function periodOf(starts: number[]): number {
  let period = Infinity
  for (let i = 1; i < starts.length; i++) {
    const gap = starts[i]! - starts[i - 1]!
    if (gap > 0) {
      period = Math.min(period, gap)
    }
  }

  return Number.isFinite(period) ? period : fallbackPeriod
}

type EngineReading = { value: number; maximum?: number } | null

/** What `summary` holds of `source`, `null` when it holds nothing of it. */
function summaryReading(source: EngineDataSource, summary: EngineMetricsSummary): EngineReading {
  const spread = (value: { average: number; maximum: number } | null) =>
    value == null ? null : { value: value.average, maximum: value.maximum }

  switch (source.metric) {
    case 'process-cpu':
      return spread(summary.process_cpu)
    case 'process-memory':
      return spread(summary.process_memory)
    case 'system-cpu':
      return spread(summary.system_cpu)
    case 'system-memory':
      return spread(summary.system_memory)
    case 'database-cpu':
      return spread(summary.database_cpu)
    case 'database-memory':
      return spread(summary.database_memory)
    case 'database-size':
      return { value: summary.database_size }
    case 'disk-used': {
      const disk = summary.disks.find((current) => current.mount_point === source.mount)
      return disk == null ? null : { value: disk.used }
    }

    // A summary keeps no table sizes, so a table's history is the last hour alone.
    case 'table-size':
      return null
  }
}

/** What `measurement` holds of `source`, `null` when it holds nothing of it. */
function measurementReading(source: EngineDataSource, measurement: EngineMetrics): EngineReading {
  const reading = (value: number | undefined) => (value == null ? null : { value })

  switch (source.metric) {
    case 'process-cpu':
      return reading(measurement.process.cpu)
    case 'process-memory':
      return reading(measurement.process.memory)
    case 'system-cpu':
      return reading(measurement.system.cpu)
    case 'system-memory':
      return reading(measurement.system.memory)
    case 'database-cpu':
      return reading(measurement.database_server?.cpu)
    case 'database-memory':
      return reading(measurement.database_server?.memory)
    case 'database-size':
      return reading(measurement.database_size)
    case 'disk-used':
      return reading(measurement.disks.find((disk) => disk.mount_point === source.mount)?.used)
    case 'table-size':
      return reading(measurement.tables.find((table) => table.name === source.table)?.bytes)
  }
}

/** `source`'s values in an engine history: one point per stored period, then one per
measurement of the last hour. A stored period the measurements also cover is left out, so no
measurement counts twice. */
export function engineSeries(source: EngineDataSource, history: EngineMetricsHistory): DataSeries {
  const live = history.live.map((measurement) => ({
    at: utc(measurement.timestamp).valueOf(),
    reading: measurementReading(source, measurement),
  }))
  const liveStart = live[0]?.at ?? Infinity

  const stored = history.stored
    .map((summary) => ({ summary, at: utc(summary.timestamp).valueOf() }))
    .filter(({ at }) => at < liveStart)
  const period = periodOf(stored.map(({ at }) => at))

  const points: DataPoint[] = []
  for (const { summary, at } of stored) {
    const reading = summaryReading(source, summary)
    if (reading != null) {
      const end = Math.min(at + period, liveStart)
      points.push({
        start: at,
        end,
        value: reading.value,
        weight: summary.measurements,
        ...keptMaximum(reading),
      })
    }
  }

  for (const { at, reading } of live) {
    if (reading != null) {
      points.push({
        start: at,
        end: at,
        value: reading.value,
        weight: 1,
        maximum: reading.value,
        minimum: reading.value,
      })
    }
  }

  return { points, available: points.length > 0, observedAt: points.at(-1)?.end ?? null }
}

/** The maximum a reading keeps, as a point's optional field. */
function keptMaximum(reading: { value: number; maximum?: number }): { maximum?: number } {
  return reading.maximum == null ? {} : { maximum: reading.maximum }
}

/** What `reading` holds of `source`, `null` when the component did nothing it measures. */
function componentReading(
  source: ComponentDataSource,
  reading: ComponentMetricsReading,
): Omit<DataPoint, 'start' | 'end' | 'weight'> | null {
  switch (source.metric) {
    case 'received-bytes':
    case 'received-messages':
    case 'reconnects': {
      const connections = reading.connections.filter(
        (connection) => source.connection == null || connection.name === source.connection,
      )
      if (connections.length === 0) {
        return null
      }

      const field = {
        'received-bytes': 'bytes',
        'received-messages': 'messages',
        reconnects: 'reconnects',
      } as const
      const value = connections.reduce(
        (sum, connection) => sum + connection[field[source.metric]],
        0,
      )
      return { value }
    }

    case 'runs':
    case 'failures':
    case 'run-seconds':
    case 'average-run':
    case 'longest-run': {
      const runs = reading.runs.filter(
        (run) =>
          source.run == null || (run.kind === source.run.kind && run.name === source.run.name),
      )
      if (runs.length === 0) {
        return null
      }

      const count = runs.reduce((sum, run) => sum + run.count, 0)
      const seconds = runs.reduce((sum, run) => sum + run.seconds, 0)
      switch (source.metric) {
        case 'runs':
          return { value: count }
        case 'failures':
          return { value: runs.reduce((sum, run) => sum + run.failures, 0) }
        case 'run-seconds':
          return { value: seconds }
        case 'average-run':
          return count === 0
            ? null
            : { value: seconds / count, parts: { numerator: seconds, denominator: count } }
        case 'longest-run': {
          const longest = Math.max(...runs.map((run) => run.longest))
          return { value: longest, maximum: longest }
        }
      }
    }
  }
}

/** `source`'s values in a component's history, one point per reading. A reading is left out
where the component did nothing in its interval, so an interval with no point holds zero. */
export function componentSeries(
  source: ComponentDataSource,
  history: ComponentMetricsHistory,
): DataSeries {
  const points: DataPoint[] = []
  for (const readings of [history.stored, history.live]) {
    const starts = readings.map((reading) => utc(reading.timestamp).valueOf())
    const period = periodOf(starts)
    for (const [index, reading] of readings.entries()) {
      const value = componentReading(source, reading)
      if (value != null) {
        const start = starts[index]!
        points.push({ start, end: start + period, weight: 1, ...value })
      }
    }
  }

  points.sort((first, second) => first.start - second.start)
  return { points, available: true, observedAt: points.at(-1)?.end ?? null }
}

/** `source`'s values in a record aggregate, one point per bucket holding records. */
export function aggregateSeries(source: RecordsDataSource, aggregate: RecordAggregate): DataSeries {
  const points = aggregate.buckets.flatMap((bucket): DataPoint[] => {
    const start = utc(bucket.start).valueOf()
    const end = utc(bucket.end).valueOf()
    const bytes = bucket.bytes ?? 0
    switch (source.measure) {
      case 'count':
        return [{ start, end, value: bucket.count, weight: 1 }]
      case 'bytes':
        return [{ start, end, value: bytes, weight: 1 }]
      case 'average-size':
        return bucket.count === 0
          ? []
          : [
              {
                start,
                end,
                value: bytes / bucket.count,
                weight: 1,
                parts: { numerator: bytes, denominator: bucket.count },
              },
            ]
    }
  })

  return { points, available: true, observedAt: utc(aggregate.before).valueOf() }
}

/** A particle field's values in a record aggregate asked for its `field`, one point per bucket
whose records hold a number there, valued at the bucket's mean. */
export function fieldSeries(aggregate: RecordAggregate): DataSeries {
  const points = aggregate.buckets.flatMap((bucket): DataPoint[] => {
    const field = bucket.field
    if (field == null || field.count === 0) {
      return []
    }

    return [
      {
        start: utc(bucket.start).valueOf(),
        end: utc(bucket.end).valueOf(),
        value: field.sum / field.count,
        weight: field.count,
        ...(field.maximum == null ? {} : { maximum: field.maximum }),
        ...(field.minimum == null ? {} : { minimum: field.minimum }),
        parts: { numerator: field.sum, denominator: field.count },
      },
    ]
  })

  return { points, available: true, observedAt: utc(aggregate.before).valueOf() }
}

/** The statistics of `series` that `capabilities` support, leaving out any that its points cannot
give exactly. A total's average is per interval, a gauge's is weighted by how many measurements
each point averages, and a ratio's divides its summed parts. An extremum comes only from points
keeping it, never from a mean. */
export function dataStatistics(
  series: DataSeries,
  capabilities: DataCapabilities,
): Partial<Record<DataStatistic, number>> {
  const points = series.points
  if (points.length === 0) {
    return {}
  }

  const statistics: Partial<Record<DataStatistic, number>> = {}
  for (const statistic of capabilities.statistics) {
    const value = statisticOf(statistic, points, capabilities)
    if (value != null) {
      statistics[statistic] = value
    }
  }

  return statistics
}

function statisticOf(
  statistic: DataStatistic,
  points: DataPoint[],
  capabilities: DataCapabilities,
): number | null {
  switch (statistic) {
    case 'total':
      return capabilities.semantics === 'total' ? sum(points.map((point) => point.value)) : null
    case 'average':
      return averageOf(points, capabilities)
    case 'maximum':
      return extremum(
        points.map((point) => point.maximum ?? exact(point)),
        Math.max,
      )
    case 'minimum':
      return extremum(
        points.map((point) => point.minimum ?? exact(point)),
        Math.min,
      )
  }
}

/** A point's value where it is itself a measurement or a total rather than a mean of several. */
function exact(point: DataPoint): number | undefined {
  return point.weight === 1 && point.parts == null ? point.value : undefined
}

function extremum(values: (number | undefined)[], pick: (...values: number[]) => number) {
  return values.some((value) => value == null) ? null : pick(...(values as number[]))
}

function averageOf(points: DataPoint[], capabilities: DataCapabilities): number | null {
  switch (capabilities.semantics) {
    case 'total':
      return sum(points.map((point) => point.value)) / points.length
    case 'gauge': {
      const weight = sum(points.map((point) => point.weight))
      return weight === 0 ? null : sum(points.map((point) => point.value * point.weight)) / weight
    }

    case 'ratio': {
      const parts = points.map((point) => point.parts)
      if (parts.some((part) => part == null)) {
        return null
      }

      const denominator = sum(parts.map((part) => part!.denominator))
      return denominator === 0 ? null : sum(parts.map((part) => part!.numerator)) / denominator
    }
  }
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

const refetchInterval = duration(5, 's').asMilliseconds()

/** The engine's metrics over `span`, refreshed each measurement. Every caller asking for one span
shares one query, so a page and any number of widgets fetch it once. */
export function useEngineMetricsHistory(span: MaybeRefOrGetter<StatisticsSpan>) {
  const engine = useEngine()
  const query = useQuery({
    queryKey: computed(() => ['engine-metrics', toValue(span)]),
    queryFn: () => engine.metrics(statisticsSpanStart(toValue(span))),
    refetchInterval,
    placeholderData: (previous) => previous,
  })

  return computed(() => query.data.value ?? null)
}

/** A component's metrics over `span`, refreshed each measurement and shared per component and
span. `null` while loading and while `address` is unset. */
export function useComponentMetricsHistory(
  address: MaybeRefOrGetter<Address | null>,
  span: MaybeRefOrGetter<StatisticsSpan>,
) {
  const engine = useEngine()
  const query = useQuery({
    queryKey: computed(() => ['component-metrics', toValue(address)?.toString(), toValue(span)]),
    queryFn: () =>
      // Enabled only with an address.
      engine.components.getMetrics(toValue(address)!, statisticsSpanStart(toValue(span))),
    enabled: computed(() => toValue(address) != null),
    refetchInterval,
    placeholderData: (previous) => previous,
  })

  return computed(() => query.data.value ?? null)
}

/** The filter a records source selects by: its query compiled, which supersedes the flat filter as
it does in a list widget, or the flat filter where the query is empty. */
export function recordsFilter(source: RecordsDataSource): CompiledFilter {
  return source.query.length > 0 ? compileQuery(source.query) : { ...source.filter }
}

/** The window a range asks an aggregate for, a live range counting back from when it fetches. */
function windowOf(range: TimeRange): { after: string; before?: string } {
  if (range.mode === 'live') {
    return { after: utc(Date.now() - range.span).toISOString() }
  }

  return { after: utc(range.start).toISOString(), before: utc(range.end).toISOString() }
}

/** The stored records `source` selects, totaled per `every` bucket, or `null` while loading.

`range` replaces the filter's own window when given, and a live range is keyed by its span alone
so its moving ends do not refetch on every tick. `resolve` turns the filter's address selector into
the one the server reads, such as a workspace resolving a relative address. The server keeps whole
hours cached against each hour's generation, so the refresh each measurement costs the edges.
*/
export function useRecordAggregate(options: {
  source: MaybeRefOrGetter<RecordsDataSource | null>
  every: MaybeRefOrGetter<RecordCountBucket | undefined>
  range?: MaybeRefOrGetter<TimeRange | null>
  resolve?: (address: string | AddressSelector | null | undefined) => AddressSelector | null
}) {
  const engine = useEngine()
  const rangeKey = computed(() => {
    const range = toValue(options.range) ?? null
    if (range == null) {
      return null
    }

    return range.mode === 'live' ? `live|${range.span}` : `fixed|${range.start}|${range.end}`
  })

  const query = useQuery({
    queryKey: computed(() => [
      'record-aggregate',
      JSON.stringify(toValue(options.source)),
      toValue(options.every),
      rangeKey.value,
    ]),
    queryFn: async () => {
      // Enabled only with a source.
      const source = toValue(options.source)!
      const range = toValue(options.range) ?? null
      const compiled = recordsFilter(source)
      const address = compiled.address as string | AddressSelector | null | undefined
      // The compiled query carries `and` and `or` groups, which the server reads and the typed
      // filter models do not describe.
      const filter = {
        ...compiled,
        ...(options.resolve == null ? {} : { address: options.resolve(address) }),
        ...(range == null ? {} : { timespan: undefined, ...windowOf(range) }),
      } as never
      const request = { every: toValue(options.every) }
      switch (source.family) {
        case 'messages':
          return await engine.messages.aggregate(filter, request)
        case 'particles':
          return await engine.particles.aggregate(filter, request)
        case 'alerts':
          return await engine.alerts.aggregate(filter, request)
        case 'logs':
          return await engine.logs.aggregate(filter, request)
      }
    },
    enabled: computed(() => toValue(options.source) != null),
    refetchInterval,
    placeholderData: (previous) => previous,
  })

  return computed(() => query.data.value ?? null)
}

import { useQueries } from '@tanstack/vue-query'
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
import type { RecordAggregate, RecordCountBucket, RecordTotals } from '@/api/records'
import { dataCapabilities } from '@/data-sources'
import type {
  ComponentDataSource,
  DataCapabilities,
  DataEntry,
  DataSource,
  DataStatistic,
  EngineDataSource,
  ParticleDataSource,
  RecordsDataSource,
} from '@/data-sources'
import { compileQuery } from '@/filters/compile'
import type { CompiledFilter } from '@/filters/compile'
import {
  type StatisticsSpan,
  statisticsSpanNames,
  statisticsSpans,
  statisticsSpanStart,
} from '@/statistics-span'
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
give exactly. A gauge's average is weighted by how many measurements each point averages, and a
ratio's divides its summed parts. An extremum comes only from points keeping it, never from a
mean. A total over a span holding nothing is zero, the one statistic an empty series gives. */
export function dataStatistics(
  series: DataSeries,
  capabilities: DataCapabilities,
): Partial<Record<DataStatistic, number>> {
  const points = series.points
  if (points.length === 0) {
    return capabilities.statistics.includes('total') ? { total: 0 } : {}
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
      return null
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

type Engine = ReturnType<typeof useEngine>

/** Turns a records source's address selector into the one the server reads, such as a workspace
resolving a relative address. */
export type FilterAddressResolver = (
  address: string | AddressSelector | null | undefined,
) => AddressSelector | null

/** Turns a component source's address, relative or absolute, into the component it names. */
export type ComponentAddressResolver = (address: string) => Address | null

/** The smallest statistics span reaching back to `start`, in milliseconds since the epoch. */
export function spanReaching(start: number, now = Date.now()): StatisticsSpan {
  const hours = (now - start) / duration(1, 'hour').asMilliseconds()
  return statisticsSpanNames.find((span) => statisticsSpans[span].hours >= hours) ?? 'year'
}

const longestHourly = duration(2, 'days').asMilliseconds()
const longestDaily = duration(92, 'days').asMilliseconds()

/** The aggregate bucket drawing a span of `length` milliseconds as a readable number of bars. */
export function bucketFor(length: number): RecordCountBucket {
  if (length <= longestHourly) {
    return 'hour'
  }

  return length <= longestDaily ? 'day' : 'month'
}

/** When `range` starts, a live range counting back from now. */
function rangeStart(range: TimeRange, now = Date.now()): number {
  return range.mode === 'live' ? now - range.span : range.start
}

/** How long `range` is, in milliseconds. */
function rangeLength(range: TimeRange): number {
  return range.mode === 'live' ? range.span : range.end - range.start
}

/** Keeps the last answer up while a changed key loads, so a view does not blank between them. */
function keepPrevious<Data>(previous: Data | undefined): Data | undefined {
  return previous
}

/** The shared query for the engine's metrics over `span`. Every caller asking for one span shares
it, so a page and any number of widgets fetch it once. */
function engineMetricsQuery(engine: Engine, span: StatisticsSpan) {
  return {
    queryKey: ['engine-metrics', span],
    queryFn: () => engine.metrics(statisticsSpanStart(span)),
  }
}

/** The shared query for a component's metrics over `span`, one per component and span. */
function componentMetricsQuery(engine: Engine, address: Address, span: StatisticsSpan) {
  return {
    queryKey: ['component-metrics', address.toString(), span],
    queryFn: () => engine.components.getMetrics(address, statisticsSpanStart(span)),
  }
}

/** The window a range asks an aggregate for, a live range counting back from when it fetches. */
function windowOf(range: TimeRange): { after: string; before?: string } {
  if (range.mode === 'live') {
    return { after: utc(Date.now() - range.span).toISOString() }
  }

  return { after: utc(range.start).toISOString(), before: utc(range.end).toISOString() }
}

/** The shared query for the stored records `source` selects, totaled per `every` bucket.

`range` replaces the filter's own window when given, and a live range is keyed by its span alone
so its moving ends do not refetch on every tick. A fixed range is history, so it is fetched once
rather than polled. The server keeps whole hours cached against each hour's generation, so the
refresh of a live range costs its edges.
*/
function recordAggregateQuery(
  engine: Engine,
  source: RecordsDataSource,
  every: RecordCountBucket | undefined,
  range: TimeRange | null,
  resolve: FilterAddressResolver | undefined,
) {
  const rangeKey =
    range == null
      ? null
      : range.mode === 'live'
        ? `live|${range.span}`
        : `fixed|${range.start}|${range.end}`

  const interval: number | false = range?.mode === 'fixed' ? false : refetchInterval

  return {
    queryKey: ['record-aggregate', JSON.stringify(source), every, rangeKey],
    queryFn: async () => {
      const compiled = recordsFilter(source, resolve)
      const address = compiled.address as string | AddressSelector | null | undefined
      // The compiled query carries a `where` tree, which the server reads and the typed filter
      // models do not describe.
      const filter = {
        ...compiled,
        ...(resolve == null ? {} : { address: resolve(address) }),
        ...(range == null ? {} : { timespan: undefined, ...windowOf(range) }),
      } as never
      const request = { every }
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
    refetchInterval: interval,
  }
}

/** The values of every entry in `entries` that is not a particle source, by entry ID, over
`range`. Particle entries load through `useParticleHistory`, which streams them.

Entries naming one target over one range share one query, so a chart plotting several measures
of one engine history fetches it once. An entry whose target does not resolve, or whose query has
not answered yet, has no series.
*/
export function useDataSeries(options: {
  entries: MaybeRefOrGetter<readonly DataEntry[]>
  range: MaybeRefOrGetter<TimeRange>
  resolveFilter?: FilterAddressResolver
  resolveComponent?: ComponentAddressResolver
}) {
  const engine = useEngine()

  type Loaded =
    | { kind: 'engine'; entry: DataEntry; source: EngineDataSource }
    | { kind: 'component'; entry: DataEntry; source: ComponentDataSource; address: Address }
    | { kind: 'records'; entry: DataEntry; source: RecordsDataSource }

  const loaded = computed(() =>
    toValue(options.entries).flatMap((entry): Loaded[] => {
      const { source } = entry
      switch (source.kind) {
        case 'particle':
          return []
        case 'component': {
          const address = options.resolveComponent?.(source.address) ?? null
          return address == null ? [] : [{ kind: 'component', entry, source, address }]
        }

        case 'engine':
          return [{ kind: 'engine', entry, source }]
        case 'records':
          return [{ kind: 'records', entry, source }]
      }
    }),
  )

  const results = useQueries({
    queries: computed(() => {
      const range = toValue(options.range)
      const span = spanReaching(rangeStart(range))
      return loaded.value.map((item) => {
        switch (item.kind) {
          case 'engine':
            return {
              ...engineMetricsQuery(engine, span),
              refetchInterval,
              placeholderData: keepPrevious,
            }
          case 'component':
            return {
              ...componentMetricsQuery(engine, item.address, span),
              refetchInterval,
              placeholderData: keepPrevious,
            }
          case 'records':
            return {
              ...recordAggregateQuery(
                engine,
                item.source,
                bucketFor(rangeLength(range)),
                range,
                options.resolveFilter,
              ),
              placeholderData: keepPrevious,
            }
        }
      })
    }),
  })

  const series = computed(() => {
    const byId = new Map<string, DataSeries>()
    for (const [index, item] of loaded.value.entries()) {
      const data: unknown = results.value[index]?.data
      if (data == null) {
        continue
      }

      // Each query's key fixes what it answers with, which is the one its source's kind asks.
      switch (item.kind) {
        case 'engine':
          byId.set(item.entry.id, engineSeries(item.source, data as EngineMetricsHistory))
          break
        case 'component':
          byId.set(item.entry.id, componentSeries(item.source, data as ComponentMetricsHistory))
          break
        case 'records':
          byId.set(item.entry.id, aggregateSeries(item.source, data as RecordAggregate))
          break
      }
    }

    return byId
  })

  const isLoading = computed(() => results.value.some((result) => result.isPending))

  return { series, isLoading }
}

/** A source's value as a meter shows it: a gauge's latest, or a total's or a ratio's over the
trailing window. `value` is unset where nothing was read. */
export type DataReading = {
  value: number | undefined
  /** When the value was measured, `null` when nothing was read. */
  observedAt: number | null
  /** Whether the source holds values at all, which differs from values of zero. */
  available: boolean
}

/** `source`'s reading from its values `series` over the window that starts at `windowStart`. */
export function dataReading(
  source: DataSource,
  series: DataSeries | undefined,
  windowStart: number,
): DataReading {
  if (series == null) {
    return { value: undefined, observedAt: null, available: true }
  }

  if (!series.available) {
    return { value: undefined, observedAt: null, available: false }
  }

  const capabilities = dataCapabilities(source)
  if (capabilities.semantics === 'gauge') {
    return {
      value: series.points.at(-1)?.value,
      observedAt: series.observedAt,
      available: series.available,
    }
  }

  const inWindow = {
    ...series,
    points: series.points.filter((point) => point.start >= windowStart),
  }
  const statistic = capabilities.semantics === 'total' ? 'total' : capabilities.statistics[0]
  return {
    value: statistic == null ? undefined : dataStatistics(inWindow, capabilities)[statistic],
    observedAt: series.observedAt,
    available: series.available,
  }
}

/** The reading of a source other than a particle's, which a meter reads through
`useLatestParticle`, over the trailing window `over` milliseconds long. */
export function useDataReading(options: {
  source: MaybeRefOrGetter<DataSource | null>
  over: MaybeRefOrGetter<number>
  resolveFilter?: FilterAddressResolver
  resolveComponent?: ComponentAddressResolver
}) {
  const entries = computed((): DataEntry[] => {
    const source = toValue(options.source)
    return source == null || source.kind === 'particle'
      ? []
      : [{ id: 'reading', source, label: null, color: null }]
  })

  const loading = useDataSeries({
    entries,
    range: () => ({ mode: 'live', span: toValue(options.over) }),
    resolveFilter: options.resolveFilter,
    resolveComponent: options.resolveComponent,
  })

  const reading = computed(() => {
    const source = toValue(options.source)
    if (source == null || source.kind === 'particle') {
      return null
    }

    const windowStart = Date.now() - toValue(options.over)
    return dataReading(source, loading.series.value.get('reading'), windowStart)
  })

  return { reading, isLoading: loading.isLoading }
}

/** The engine's metrics over `span`, refreshed each measurement and shared per span. */
export function useEngineMetricsHistory(span: MaybeRefOrGetter<StatisticsSpan>) {
  const engine = useEngine()
  const definition = computed(() => engineMetricsQuery(engine, toValue(span)))
  const query = useQuery({
    queryKey: computed(() => definition.value.queryKey),
    queryFn: () => definition.value.queryFn(),
    refetchInterval,
    placeholderData: keepPrevious,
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

  // Read only while enabled, which needs an address.
  const definition = () => componentMetricsQuery(engine, toValue(address)!, toValue(span))
  const query = useQuery({
    queryKey: computed(() => ['component-metrics', toValue(address)?.toString(), toValue(span)]),
    queryFn: () => definition().queryFn(),
    enabled: computed(() => toValue(address) != null),
    refetchInterval,
    placeholderData: keepPrevious,
  })

  return computed(() => query.data.value ?? null)
}

/** The filter a records source selects by: its query compiled, which supersedes the flat filter as
it does in a list widget, or the flat filter where the query is empty. `resolve` rewrites the
address selectors inside the query's `where` tree. */
export function recordsFilter(
  source: RecordsDataSource,
  resolve?: FilterAddressResolver,
): CompiledFilter {
  if (source.query.length === 0) {
    return { ...source.filter }
  }

  return compileQuery(
    source.query,
    resolve == null ? undefined : (selector) => resolve(selector)?.toString() ?? selector,
  )
}

/** The stored records `source` selects, totaled per `every` bucket, or `null` while loading. See
`recordAggregateQuery` for how `range` and `resolve` apply. */
export function useRecordAggregate(options: {
  source: MaybeRefOrGetter<RecordsDataSource | null>
  every: MaybeRefOrGetter<RecordCountBucket | undefined>
  range?: MaybeRefOrGetter<TimeRange | null>
  resolve?: FilterAddressResolver
}) {
  const engine = useEngine()

  // Read only while enabled, which needs a source.
  const definition = () =>
    recordAggregateQuery(
      engine,
      toValue(options.source)!,
      toValue(options.every),
      toValue(options.range) ?? null,
      options.resolve,
    )

  const query = useQuery({
    queryKey: computed(() =>
      toValue(options.source) == null ? ['record-aggregate', null] : definition().queryKey,
    ),
    queryFn: () => definition().queryFn(),
    enabled: computed(() => toValue(options.source) != null),
    refetchInterval: () => (toValue(options.source) == null ? false : definition().refetchInterval),
    placeholderData: keepPrevious,
  })

  return computed(() => query.data.value ?? null)
}

/** The totals of one particle field over a span for one connection, `null` naming records no
connection produced. */
export type ParticleFieldTotals = { connection: string | null; totals: RecordTotals }

/** The number statistics of each particle entry's field over `span`, per entry ID and split by
connection, read from the records themselves since a chart's points are subsampled.

An entry whose address does not resolve, or that names no field, has none. The split reads every
connection at once, so a table finds connections the type does not declare.
*/
export function useParticleFieldTotals(options: {
  entries: MaybeRefOrGetter<readonly DataEntry[]>
  span: MaybeRefOrGetter<StatisticsSpan>
  resolve: (address: AddressSelector | null | undefined) => AddressSelector | null
}) {
  const engine = useEngine()

  type Loaded = { entry: DataEntry; source: ParticleDataSource; address: AddressSelector }

  const loaded = computed(() =>
    toValue(options.entries).flatMap((entry): Loaded[] => {
      const { source } = entry
      if (source.kind !== 'particle' || source.field == null) {
        return []
      }

      const address = options.resolve(source.address)
      return address == null ? [] : [{ entry, source, address }]
    }),
  )

  const results = useQueries({
    queries: computed(() => {
      const span = toValue(options.span)
      return loaded.value.map(({ source, address }) => {
        const named = source.connection.kind === 'named' ? source.connection.name : undefined
        return {
          queryKey: [
            'particle-field-totals',
            address.toString(),
            source.type,
            source.field,
            named,
            span,
          ],
          queryFn: () =>
            engine.particles.aggregate(
              {
                address,
                type: source.type ?? undefined,
                connection: named,
                after: statisticsSpanStart(span),
              },
              { by: ['connection'], field: source.field ?? undefined },
            ),
          refetchInterval,
          placeholderData: keepPrevious,
        }
      })
    }),
  })

  return computed(() => {
    const byId = new Map<string, ParticleFieldTotals[]>()
    for (const [index, { entry }] of loaded.value.entries()) {
      const aggregate = results.value[index]?.data
      if (aggregate != null) {
        byId.set(
          entry.id,
          aggregate.buckets.map((bucket) => ({
            connection: bucket.key?.connection ?? null,
            totals: bucket,
          })),
        )
      }
    }

    return byId
  })
}

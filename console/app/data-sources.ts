import { v7 } from 'uuid'
import * as z from 'zod'

import { AddressSelectorModel } from '@/api/address'
import { AlertFilterModel } from '@/api/alerts'
import { ComponentRunKindModel } from '@/api/component-metrics'
import { LogEntryFilterModel } from '@/api/logs'
import { MessageFilterModel } from '@/api/messages'
import { ParticleFilterModel } from '@/api/particles'
import { FilterQueryModel } from '@/filters/model'
import { safeArrayOf } from '@/utilities'

/** Which connections' particles a particle source reads.

`all` reads every connection's, which a chart draws as one line per connection it finds and a
meter narrows to one by its own choice. `unattributed` reads only particles no connection produced,
which `all` includes too. */
export type DataConnection = z.infer<typeof DataConnectionModel>
export const DataConnectionModel = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('named'), name: z.string().min(1) }),
  z.object({ kind: z.literal('unattributed') }),
])

/** A field of the particles one component, or the components a selector names, produces. */
export type ParticleDataSource = z.infer<typeof ParticleDataSourceModel>
export const ParticleDataSourceModel = z.object({
  kind: z.literal('particle'),
  address: AddressSelectorModel.nullish(),
  type: z.string().nullish(),
  field: z.string().nullish(),
  connection: DataConnectionModel.catch(() => ({ kind: 'all' as const })),
})

/** What a records source measures of the records it selects over an interval. */
export type RecordsDataMeasure = z.infer<typeof RecordsDataMeasureModel>
export const RecordsDataMeasureModel = z.enum(['count', 'bytes', 'average-size'])

const recordsSource = {
  kind: z.literal('records'),
  measure: z.literal('count'),
  query: FilterQueryModel.catch(() => []),
}

/** Stored records counted, or for messages measured by payload, over an interval, selected by
their entity's standard filter and query as the list widgets select them. */
export type RecordsDataSource = z.infer<typeof RecordsDataSourceModel>
export const RecordsDataSourceModel = z.discriminatedUnion('family', [
  z.object({
    ...recordsSource,
    family: z.literal('messages'),
    measure: RecordsDataMeasureModel,
    filter: MessageFilterModel.catch(() => ({})),
  }),
  z.object({
    ...recordsSource,
    family: z.literal('particles'),
    filter: ParticleFilterModel.catch(() => ({})),
  }),
  z.object({
    ...recordsSource,
    family: z.literal('alerts'),
    filter: AlertFilterModel.catch(() => ({})),
  }),
  z.object({
    ...recordsSource,
    family: z.literal('logs'),
    filter: LogEntryFilterModel.catch(() => ({})),
  }),
])

/** An engine figure needing no target. */
export const EngineDataMetricModel = z.enum([
  'process-cpu',
  'process-memory',
  'system-cpu',
  'system-memory',
  'database-cpu',
  'database-memory',
  'database-size',
])

/** A sampled engine or host figure. A disk and a table are named, never indexed, so the source
keeps its target as the engine's list of them changes. */
export type EngineDataSource = z.infer<typeof EngineDataSourceModel>
export const EngineDataSourceModel = z.discriminatedUnion('metric', [
  z.object({ kind: z.literal('engine'), metric: EngineDataMetricModel }),
  z.object({ kind: z.literal('engine'), metric: z.literal('disk-used'), mount: z.string().min(1) }),
  z.object({
    kind: z.literal('engine'),
    metric: z.literal('table-size'),
    table: z.string().min(1),
  }),
])

/** A run of one routine, job or procedure, by kind and name. */
export type DataRun = z.infer<typeof DataRunModel>
export const DataRunModel = z.object({ kind: ComponentRunKindModel, name: z.string().min(1) })

const componentSource = <Metric extends string, Extra extends z.ZodRawShape>(
  metrics: readonly [Metric, ...Metric[]],
  extra: Extra,
) =>
  z.object({
    kind: z.literal('component'),
    /** As `resolveWidgetAddress` reads it, so a relative address follows a moved workspace. */
    address: z.string().min(1),
    metric: z.enum(metrics),
    ...extra,
  })

/** What one component did during each measurement interval, which is activity, not storage: a
message received is counted here whether or not it is kept. */
export type ComponentDataSource = z.infer<typeof ComponentDataSourceModel>
export const ComponentDataSourceModel = z.discriminatedUnion('metric', [
  componentSource(['received-bytes', 'received-messages', 'reconnects'] as const, {
    /** One connection's activity, or every connection's together when unset. */
    connection: z.string().nullish(),
  }),
  componentSource(['runs', 'failures', 'run-seconds', 'average-run', 'longest-run'] as const, {
    /** One routine's, job's or procedure's runs, or every run together when unset. */
    run: DataRunModel.nullish(),
  }),
])

/** What a chart, meter or table shows, independent of how it shows it. */
export type DataSource = z.infer<typeof DataSourceModel>
export const DataSourceModel = z.discriminatedUnion('kind', [
  ParticleDataSourceModel,
  RecordsDataSourceModel,
  EngineDataSourceModel,
  ComponentDataSourceModel,
])

/** How a source's values combine over time. A gauge is read at an instant, a total adds across
intervals, and a ratio divides two totals so it combines through them. */
export type DataSemantics = 'gauge' | 'total' | 'ratio'

/** A statistic a table column can show. */
export type DataStatistic = 'average' | 'minimum' | 'maximum' | 'total'

/** The canonical unit of a source's values, which decides the axis they share. `null` when
unknown, which never merges with a known unit. */
export type DataUnit = 'bytes' | 'percent' | 'seconds' | 'count' | null

/** What a source's values are and which views and statistics they support. */
export type DataCapabilities = {
  /** Whether values are always numbers. A particle field may hold anything. */
  numeric: boolean
  unit: DataUnit
  semantics: DataSemantics
  statistics: DataStatistic[]
}

const gauge = (unit: DataUnit, numeric = true): DataCapabilities => ({
  numeric,
  unit,
  semantics: 'gauge',
  statistics: ['average', 'minimum', 'maximum'],
})

const total = (unit: DataUnit): DataCapabilities => ({
  numeric: true,
  unit,
  semantics: 'total',
  statistics: ['average', 'minimum', 'maximum', 'total'],
})

const ratio = (unit: DataUnit, statistics: DataStatistic[] = ['average']): DataCapabilities => ({
  numeric: true,
  unit,
  semantics: 'ratio',
  statistics,
})

/** What `source` supports. Engine summaries store averages and maxima but no minima. */
export function dataCapabilities(source: DataSource): DataCapabilities {
  switch (source.kind) {
    case 'particle':
      return gauge(null, false)
    case 'records':
      switch (source.measure) {
        case 'count':
          return total('count')
        case 'bytes':
          return total('bytes')
        case 'average-size':
          return ratio('bytes')
      }

      break
    case 'engine': {
      const unit: DataUnit = source.metric.endsWith('cpu') ? 'percent' : 'bytes'
      return { ...gauge(unit), statistics: ['average', 'maximum'] }
    }

    case 'component':
      switch (source.metric) {
        case 'received-bytes':
          return total('bytes')
        case 'received-messages':
        case 'reconnects':
        case 'runs':
        case 'failures':
          return total('count')
        case 'run-seconds':
          return total('seconds')
        case 'average-run':
          return ratio('seconds')
        case 'longest-run':
          return ratio('seconds', ['maximum'])
      }
  }
}

/** One source a chart or table shows, with how it is labeled and drawn. */
export type DataEntry = z.infer<typeof DataEntryModel>
export const DataEntryModel = z.object({
  id: z.string().catch(() => v7()),
  source: DataSourceModel,
  /** The entry's name, derived from its source when unset. */
  label: z.string().nullish(),
  /** As `#rrggbb`, written when the entry is added and editable after. */
  color: z.string().nullish(),
})

/** A widget's entries, dropping one that no longer parses rather than the whole list. */
export const DataEntriesModel = safeArrayOf(DataEntryModel)

/** A legacy connection field as a selection, unset meaning every connection. */
function connectionOf(connection: unknown): DataConnection {
  return typeof connection === 'string' && connection !== ''
    ? { kind: 'named', name: connection }
    : { kind: 'all' }
}

type Raw = Record<string, unknown>

const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value != null

/** A stored chart's particle groups and their series as entries, one per series, in order.

Each entry keeps its series' ID, label and color. A series without an ID takes one derived from
the widget's ID and its place, so every read of the same stored chart yields the same entries. */
export function entriesFromLegacyChart(stored: Raw): unknown[] {
  const widget = typeof stored.id === 'string' ? stored.id : ''
  const groups = Array.isArray(stored.particles) ? stored.particles.filter(isRaw) : []

  return groups.flatMap((group, groupIndex) => {
    const series = Array.isArray(group.series) ? group.series.filter(isRaw) : []
    return series.map((line, lineIndex) => ({
      id: typeof line.id === 'string' ? line.id : `${widget}-${groupIndex}-${lineIndex}`,
      source: {
        kind: 'particle',
        address: group.address ?? null,
        type: group.type ?? null,
        field: line.field ?? null,
        connection: connectionOf(group.connection),
      },
      label: line.label ?? null,
      color: line.color ?? null,
    }))
  })
}

/** The shape each legacy chart series was drawn in, by its entry's ID. */
export function seriesTypesFromLegacyChart(stored: Raw): Record<string, unknown> {
  const entries = entriesFromLegacyChart(stored) as { id: string }[]
  const groups = Array.isArray(stored.particles) ? stored.particles.filter(isRaw) : []
  const series = groups.flatMap((group) =>
    Array.isArray(group.series) ? group.series.filter(isRaw) : [],
  )

  return Object.fromEntries(entries.map((entry, index) => [entry.id, series[index]?.type]))
}

/** A stored meter's particle fields as its source, `null` when it names no field yet. */
export function sourceFromLegacyMeter(stored: Raw): unknown {
  const named = [stored.particleAddress, stored.particleType, stored.particleField].some(
    (part) => part != null,
  )
  if (!named) {
    return null
  }

  return {
    kind: 'particle',
    address: stored.particleAddress ?? null,
    type: stored.particleType ?? null,
    field: stored.particleField ?? null,
    connection: connectionOf(stored.particleConnection),
  }
}

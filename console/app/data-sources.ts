import { v7 } from 'uuid'
import * as z from 'zod'

import { AddressSelectorModel } from '@/api/address'
import { AlertFilterModel } from '@/api/alerts'
import { ComponentRunKindModel } from '@/api/component-metrics'
import { LogEntryFilterModel } from '@/api/logs'
import { MessageFilterModel } from '@/api/messages'
import { ParticleFilterModel } from '@/api/particles'
import { filterQueryModel } from '@/filters/model'
import { safeArrayOf, toTitle } from '@/utilities'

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

const recordsShape = {
  kind: z.literal('records'),
  measure: z.literal('count'),
}

/** Stored records counted, or for messages measured by payload, over an interval, selected by
their entity's standard filter and query as the list widgets select them. */
export type RecordsDataSource = z.infer<typeof RecordsDataSourceModel>
export const RecordsDataSourceModel = z.discriminatedUnion('family', [
  z.object({
    ...recordsShape,
    family: z.literal('messages'),
    measure: RecordsDataMeasureModel,
    filter: MessageFilterModel.catch(() => ({})),
    query: filterQueryModel('messages'),
  }),
  z.object({
    ...recordsShape,
    family: z.literal('particles'),
    filter: ParticleFilterModel.catch(() => ({})),
    query: filterQueryModel('particles'),
  }),
  z.object({
    ...recordsShape,
    family: z.literal('alerts'),
    filter: AlertFilterModel.catch(() => ({})),
    query: filterQueryModel('alerts'),
  }),
  z.object({
    ...recordsShape,
    family: z.literal('logs'),
    filter: LogEntryFilterModel.catch(() => ({})),
    query: filterQueryModel('logs'),
  }),
])

/** An unfiltered records source of `family`, measuring `measure` where the family allows it and
counting otherwise, since only a message has a payload to measure. */
export function recordsSource(
  family: RecordsDataSource['family'],
  measure: RecordsDataMeasure = 'count',
): RecordsDataSource {
  if (family === 'messages') {
    return { kind: 'records', family, measure, filter: {}, query: [] }
  }

  return { kind: 'records', family, measure: 'count', filter: {}, query: [] }
}

/** An engine figure needing no target. */
export type EngineDataMetric = z.infer<typeof EngineDataMetricModel>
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

/** A total's only statistic over a span is the total itself. Its average, minimum or maximum per
interval would depend on how the span is cut, and intervals holding nothing go unreported. */
const total = (unit: DataUnit): DataCapabilities => ({
  numeric: true,
  unit,
  semantics: 'total',
  statistics: ['total'],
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

/** A new entry showing `source`, with its color left for the view to assign. */
export function dataEntry(source: DataSource, label: string | null = null): DataEntry {
  return { id: v7(), source, label, color: null }
}

/** The axis a source's values share with others: their canonical unit, or `unknown` for values
whose unit Ceres does not know, such as a particle field's. Unknown never shares with a known
unit. */
export type DataUnitGroup = Exclude<DataUnit, null> | 'unknown'

export function dataUnitGroup(source: DataSource): DataUnitGroup {
  return dataCapabilities(source).unit ?? 'unknown'
}

const recordsNames: Record<RecordsDataSource['family'], [single: string, plural: string]> = {
  messages: ['Message', 'Messages'],
  particles: ['Particle', 'Particles'],
  alerts: ['Alert', 'Alerts'],
  logs: ['Log Entry', 'Log Entries'],
}

const engineNames: Record<EngineDataMetric, string> = {
  'process-cpu': 'Engine CPU',
  'process-memory': 'Engine Memory',
  'system-cpu': 'System CPU',
  'system-memory': 'System Memory',
  'database-cpu': 'Database Server CPU',
  'database-memory': 'Database Server Memory',
  'database-size': 'Database Size',
}

const componentNames: Record<ComponentDataSource['metric'], string> = {
  'received-bytes': 'Bytes Received',
  'received-messages': 'Messages Received',
  reconnects: 'Reconnects',
  runs: 'Runs',
  failures: 'Failures',
  'run-seconds': 'Run Time',
  'average-run': 'Average Run',
  'longest-run': 'Longest Run',
}

/** What a component metric measures, without the connection or run it may be narrowed to. */
export function componentMetricName(metric: ComponentDataSource['metric']): string {
  return componentNames[metric]
}

/** What `source` measures, as a short title for a series, a row or a meter. A particle source
names its field, the part a reader picked it by. */
export function dataSourceName(source: DataSource): string {
  switch (source.kind) {
    case 'particle':
      return toTitle(source.field ?? source.type ?? 'particle')
    case 'records': {
      const [single, plural] = recordsNames[source.family]
      switch (source.measure) {
        case 'count':
          return plural
        case 'bytes':
          return `${single} Bytes`
        case 'average-size':
          return `Average ${single} Size`
      }

      break
    }

    case 'engine':
      switch (source.metric) {
        case 'disk-used':
          return `Disk Used (${source.mount})`
        case 'table-size':
          return `Table Size (${source.table})`
        default:
          return engineNames[source.metric]
      }

    case 'component': {
      const name = componentMetricName(source.metric)
      if ('connection' in source && source.connection != null) {
        return `${name} (${source.connection})`
      }

      if ('run' in source && source.run != null) {
        return `${name} (${source.run.name})`
      }

      return name
    }
  }
}

import type { ComponentInfo } from '@/api/components'
import type { EngineMetrics } from '@/api/engine-metrics'
import {
  componentMetricName,
  dataSourceName,
  recordsSource,
  type ComponentDataSource,
  type DataSource,
  type EngineDataMetric,
  type RecordsDataMeasure,
  type RecordsDataSource,
} from '@/data-sources'

/** A source the data picker offers outside the particle tree. */
export type DataChoice = {
  /** Unique within its group, for list keys and search. */
  key: string
  title: string
  /** What tells the choice apart from a neighbor of the same title, such as its connection. */
  detail: string | null
  source: DataSource
}

const recordsMeasures: [RecordsDataSource['family'], RecordsDataMeasure[]][] = [
  ['messages', ['count', 'bytes', 'average-size']],
  ['particles', ['count']],
  ['alerts', ['count']],
  ['logs', ['count']],
]

/** Every family of stored records with what it can measure, each unfiltered. A host narrows one
through the family's standard filter once it is chosen. */
export function recordsChoices(): DataChoice[] {
  return recordsMeasures.flatMap(([family, measures]) =>
    measures.map((measure) => {
      const source = recordsSource(family, measure)
      return { key: `${family}:${measure}`, title: dataSourceName(source), detail: null, source }
    }),
  )
}

const processMetrics: EngineDataMetric[] = [
  'process-cpu',
  'process-memory',
  'system-cpu',
  'system-memory',
  'database-size',
]

const databaseServerMetrics: EngineDataMetric[] = ['database-cpu', 'database-memory']

/** The engine's figures, with each disk and table `metrics` reports. The database server's are
offered only when the engine measures one, a SQLite database having no server process. */
export function engineChoices(metrics: EngineMetrics | null): DataChoice[] {
  const plain = [
    ...processMetrics,
    ...(metrics?.database_server == null ? [] : databaseServerMetrics),
  ].map((metric): DataChoice => {
    const source: DataSource = { kind: 'engine', metric }
    return { key: metric, title: dataSourceName(source), detail: null, source }
  })

  const disks = (metrics?.disks ?? []).map((disk): DataChoice => ({
    key: `disk:${disk.mount_point}`,
    title: 'Disk Used',
    detail: disk.mount_point,
    source: { kind: 'engine', metric: 'disk-used', mount: disk.mount_point },
  }))

  const tables = (metrics?.tables ?? []).map((table): DataChoice => ({
    key: `table:${table.name}`,
    title: 'Table Size',
    detail: table.name,
    source: { kind: 'engine', metric: 'table-size', table: table.name },
  }))

  return [...plain, ...disks, ...tables]
}

const connectionMetrics = ['received-messages', 'received-bytes', 'reconnects'] as const

const runMetrics = ['runs', 'failures', 'run-seconds', 'average-run', 'longest-run'] as const

/** What `component` did: its connections' traffic and its runs. Every connection's together comes
first when there are several, and a lone connection is offered by name, so a source keeps reading
the same connection as more are added. Runs are offered together and per procedure, the runs a
component declares. */
export function componentChoices(component: ComponentInfo): DataChoice[] {
  const address = component.address.toString()
  const connections = component.connections.map((connection) => ({
    name: connection.name as string | null,
    detail: connection.label ?? connection.name,
  }))

  const connectionTargets =
    connections.length > 1
      ? [{ name: null, detail: 'All Connections' }, ...connections]
      : connections

  const connectionChoices = connectionMetrics.flatMap((metric) =>
    connectionTargets.map((target): DataChoice =>
      choice({ kind: 'component', address, metric, connection: target.name }, target.detail),
    ),
  )

  const procedures = component.procedures.map((procedure) => procedure.name)
  const runChoices = runMetrics.flatMap((metric) => [
    choice({ kind: 'component', address, metric, run: null }, 'All Runs'),
    ...procedures.map((name) =>
      choice({ kind: 'component', address, metric, run: { kind: 'procedure', name } }, name),
    ),
  ])

  return [...connectionChoices, ...runChoices]
}

function choice(source: ComponentDataSource, detail: string): DataChoice {
  return {
    key: `${source.address}:${source.metric}:${detail}`,
    title: componentMetricName(source.metric),
    detail,
    source,
  }
}

/** Whether `choice` answers `search`, already trimmed and lowercased, by its title or detail. */
export function choiceMatches(choice: DataChoice, search: string): boolean {
  if (search === '') {
    return true
  }

  return [choice.title, choice.detail ?? ''].some((text) => text.toLowerCase().includes(search))
}

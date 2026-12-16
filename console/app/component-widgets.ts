import type { ComponentConnectionMetrics, ComponentRuns } from '@/api/component-metrics'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import { type ComponentDataSource, type DataSource, recordsSource } from '@/data-sources'
import { cardWidget } from '@/data-widgets'
import { createCondition } from '@/filters/model'
import type { Widget } from '@/workspace'

/** What the "Metrics" section lists of `address`: each connection's traffic, then each run's
counts and durations, one source per column it shows. The time of a connection's last message is
the section's own diagnostic, which no source reads. */
export function componentMetricsSources(
  address: string,
  shown: { connections: ComponentConnectionMetrics[]; runs: ComponentRuns[] },
): ComponentDataSource[] {
  const connections = shown.connections.flatMap(({ name }) =>
    (['received-bytes', 'received-messages', 'reconnects'] as const).map(
      (metric): ComponentDataSource => ({ kind: 'component', address, metric, connection: name }),
    ),
  )
  const runs = shown.runs.flatMap(({ kind, name }) =>
    (['runs', 'failures', 'average-run', 'longest-run'] as const).map(
      (metric): ComponentDataSource => ({
        kind: 'component',
        address,
        metric,
        run: { kind, name },
      }),
    ),
  )

  return [...connections, ...runs]
}

/** The "Metrics" section as a table with a total for what adds up. */
export function componentMetricsWidgets(
  address: string,
  shown: { connections: ComponentConnectionMetrics[]; runs: ComponentRuns[] },
): Widget[] {
  return cardWidget('Metrics', componentMetricsSources(address, shown), 'table', ['total'])
}

/** Each kind of record `address` stored, counted, narrowed through the standard filter the way a
list of its records is. */
export function componentRecordsSources(address: string): DataSource[] {
  return (['messages', 'particles', 'alerts', 'logs'] as const).map((family) => ({
    ...recordsSource(family),
    query: [createCondition('address', 'eq', address)],
  }))
}

/** The "Records" section as a chart of its counts over time. */
export function componentRecordsWidgets(address: string, view: TableChartView = 'chart'): Widget[] {
  return cardWidget('Records', componentRecordsSources(address), view, ['total'])
}

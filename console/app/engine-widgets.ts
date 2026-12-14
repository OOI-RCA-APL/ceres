import type { EngineMetrics, EngineMetricsHistory } from '@/api/engine-metrics'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import { type DataSource, type EngineDataSource, recordsSource } from '@/data-sources'
import { chartWidgetFor, namedBySource, tableWidgetFor } from '@/data-widgets'
import { type EngineResource, engineUsageSums } from '@/engine-usage'
import type { TableWidgetStatistic, Widget } from '@/workspace'

/** The workspace copy of an Engine page card: the same sources, in the view the card shows, named
after the card. Empty when the card shows no sources. */
function cardWidget(
  title: string,
  sources: DataSource[],
  view: TableChartView,
  statistics: TableWidgetStatistic[],
): Widget[] {
  const named = sources.map(namedBySource)
  const widget = view === 'chart' ? chartWidgetFor(named) : tableWidgetFor(named)
  if (widget == null) {
    return []
  }

  widget.name = title
  if (widget.type === 'table') {
    widget.statistics = statistics
  }

  return [widget]
}

/** The use of `resource` by each user the card lists over `history`, in its order. A user with no
figures, such as a database server SQLite does not have, is left out as the card leaves it out. */
export function engineUsageSources(
  history: EngineMetricsHistory | null,
  resource: EngineResource,
): EngineDataSource[] {
  return engineUsageSums(history, resource).map(({ user }) => ({
    kind: 'engine',
    metric: user.metrics[resource],
  }))
}

/** The CPU or Memory card as a widget, its table's average and peak columns included. */
export function engineUsageWidgets(
  title: string,
  history: EngineMetricsHistory | null,
  resource: EngineResource,
  view: TableChartView,
): Widget[] {
  return cardWidget(title, engineUsageSources(history, resource), view, ['average', 'maximum'])
}

/** The space used on each disk the engine reports, named by mount, so the copy keeps its disks as
the engine's list of them changes. */
export function engineDisksSources(metrics: EngineMetrics | null): EngineDataSource[] {
  return (metrics?.disks ?? []).map((disk) => ({
    kind: 'engine',
    metric: 'disk-used',
    mount: disk.mount_point,
  }))
}

export function engineDisksWidgets(metrics: EngineMetrics | null, view: TableChartView): Widget[] {
  return cardWidget('Disks', engineDisksSources(metrics), view, ['maximum'])
}

/** Each kind of record stored, counted, and in the table the database's size beside them. */
export function engineDatabaseSources(view: TableChartView): DataSource[] {
  const families = (['messages', 'particles', 'alerts', 'logs'] as const).map((family) =>
    recordsSource(family),
  )

  return view === 'table' ? [...families, { kind: 'engine', metric: 'database-size' }] : families
}

export function engineDatabaseWidgets(view: TableChartView): Widget[] {
  return cardWidget('Database', engineDatabaseSources(view), view, ['total'])
}

import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import { dataEntry, dataSourceName, type DataSource } from '@/data-sources'
import {
  type ChartWidget,
  createWidget,
  type MeterWidget,
  type TableWidget,
  type TableWidgetStatistic,
  type Widget,
} from '@/workspace'

/** A source to build a widget from, with the name a widget showing it alone takes. */
export type NamedDataSource = { source: DataSource; name: string }

/** `source` named by what it measures, the name a host without a better one gives it. */
export function namedBySource(source: DataSource): NamedDataSource {
  return { source, name: dataSourceName(source) }
}

/** One widget of `type` holding every given source as an entry, in the order given, or `null` for
none.

A widget of one source is named after it, since that name is the whole of what it shows. Several
keep the default, no one of them standing for the rest.
*/
function entriesWidgetFor<Type extends 'chart' | 'table'>(
  type: Type,
  sources: readonly NamedDataSource[],
): ((ChartWidget | TableWidget) & { type: Type }) | null {
  const [only] = sources
  if (only == null) {
    return null
  }

  const widget = createWidget(type) as (ChartWidget | TableWidget) & { type: Type }
  widget.entries = sources.map(({ source }) => dataEntry(source))
  if (sources.length === 1) {
    widget.name = only.name
  }

  return widget
}

/** One chart plotting every given source, or `null` for none. Eligibility, such as the axis
limit, is the caller's to check with `chartAccepts` before building. */
export function chartWidgetFor(sources: readonly NamedDataSource[]): ChartWidget | null {
  return entriesWidgetFor('chart', sources)
}

/** One table with a row per given source, or `null` for none. A table takes any mix of units. */
export function tableWidgetFor(sources: readonly NamedDataSource[]): TableWidget | null {
  return entriesWidgetFor('table', sources)
}

/** The workspace copy of a page's card or section: the same sources, in the view it shows, named
after it, a table with `statistics` beside "Now". Empty when it shows no sources. */
export function cardWidget(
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

/** One meter per given source, each named after it. */
export function meterWidgetsFor(sources: readonly NamedDataSource[]): MeterWidget[] {
  return sources.map(({ source, name }) => {
    const widget = createWidget('meter') as MeterWidget
    widget.name = name
    widget.source = source
    return widget
  })
}

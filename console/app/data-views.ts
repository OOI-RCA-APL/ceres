import { chartAccepts } from '@/chart-entries'
import type { DataEntry } from '@/data-sources'
import {
  type ChartWidget,
  ChartViewOptionsModel,
  createWidget,
  defaultWidgetName,
  type MeterWidget,
  MeterViewOptionsModel,
  type RetainedViews,
  type TableWidget,
  TableViewOptionsModel,
  type Widget,
} from '@/workspace'

/** A widget showing data sources, which can be shown as any of the others. */
export type DataViewWidget = ChartWidget | MeterWidget | TableWidget

export type DataView = DataViewWidget['type']

export const dataViews: readonly DataView[] = ['chart', 'table', 'meter']

export const dataViewNames: Record<DataView, string> = {
  chart: 'Chart',
  meter: 'Meter',
  table: 'Table',
}

export function isDataViewWidget(widget: Widget): widget is DataViewWidget {
  return widget.type === 'chart' || widget.type === 'meter' || widget.type === 'table'
}

/** What `widget` shows, a meter's one source as an entry named by the meter's ID, so its
thresholds keep one key across showings. */
export function dataViewEntries(widget: DataViewWidget): DataEntry[] {
  if (widget.type !== 'meter') {
    return widget.entries
  }

  return widget.source == null ? [] : [{ id: widget.id, source: widget.source, color: null }]
}

/** Why `widget` cannot be shown as `to`, or `null` when it can. Nothing is ever dropped to fit. */
export function dataViewRefusal(widget: DataViewWidget, to: DataView): string | null {
  const entries = dataViewEntries(widget)
  switch (to) {
    case 'chart':
      return chartAccepts(
        [],
        entries.map((entry) => entry.source),
      )
        ? null
        : 'A chart plots at most two units, one per axis, so these stay a table.'
    case 'meter':
      return entries.length > 1 ? 'A meter shows one source. Keep one first.' : null
    case 'table':
      return null
  }
}

/** The options `widget` shows itself with, without its sources. */
function viewOptions(widget: DataViewWidget): RetainedViews {
  switch (widget.type) {
    case 'chart':
      return { chart: ChartViewOptionsModel.parse(widget) }
    case 'meter':
      return { meter: MeterViewOptionsModel.parse(widget) }
    case 'table':
      return { table: TableViewOptionsModel.parse(widget) }
  }
}

/** How many decimal places `widget` reads its values out to. */
function decimalsOf(widget: DataViewWidget): number {
  return widget.type === 'chart' ? widget.axis.decimals : widget.decimals
}

/** `widget` shown as `to`, with the same ID, name and sources. The options of the view it leaves
are kept for a later return, those of the view it takes come back from an earlier one, and the
decimals, trailing window and thresholds the two share follow along.

Check `dataViewRefusal` first, since this drops nothing to fit the new view.
*/
export function shownAs(widget: DataViewWidget, to: DataView): DataViewWidget {
  const entries = dataViewEntries(widget)
  const retained: RetainedViews = { ...widget.retained, ...viewOptions(widget) }
  const { [to]: restored, ...kept } = retained
  const decimals = decimalsOf(widget)
  const over = widget.type === 'chart' ? undefined : widget.over

  const name = widget.name === defaultWidgetName(widget.type) ? null : widget.name
  const base = { id: widget.id, width: widget.width, frameless: widget.frameless }

  switch (to) {
    case 'chart': {
      const chart = { ...(createWidget('chart') as ChartWidget), ...restored, ...base }
      chart.entries = entries
      chart.axis = { ...chart.axis, decimals }
      chart.name = name ?? chart.name
      chart.retained = kept
      return chart
    }

    case 'table': {
      const table = { ...(createWidget('table') as TableWidget), ...restored, ...base }
      table.entries = entries
      table.decimals = decimals
      table.over = over ?? table.over
      if (widget.type === 'meter' && entries[0] != null) {
        table.thresholds = { [entries[0].id]: thresholdsOf(widget) }
      }

      table.name = name ?? table.name
      table.retained = kept
      return table
    }

    case 'meter': {
      const meter = { ...(createWidget('meter') as MeterWidget), ...restored, ...base }
      const [only] = entries
      meter.source = only?.source ?? null
      meter.decimals = decimals
      meter.over = over ?? meter.over
      if (widget.type === 'table' && only != null) {
        Object.assign(meter, widget.thresholds[only.id])
      }

      // A meter has no label of its own, so an entry's label names it.
      meter.name = name ?? only?.label ?? meter.name
      meter.retained = kept
      return meter
    }
  }
}

function thresholdsOf(meter: MeterWidget) {
  const { warningBelow, warningAbove, errorBelow, errorAbove } = meter
  return { warningBelow, warningAbove, errorBelow, errorAbove }
}

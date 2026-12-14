import { dataCapabilities, dataUnitGroup } from '@/data-sources'
import type { DataEntry, DataSource, DataUnitGroup } from '@/data-sources'
import { formatByteSize, formatNumber, formatSeconds } from '@/utilities'
import type { ChartWidget, ChartWidgetSeriesType } from '@/workspace'

/** The most unit groups one chart plots, one on each side. */
export const chartAxisLimit = 2

/** The unit groups `entries` plot, in the order their first entry appears, which is the order the
axes take them: the first on the left, the second on the right. */
export function chartUnitGroups(entries: readonly DataEntry[]): DataUnitGroup[] {
  return [...new Set(entries.map((entry) => dataUnitGroup(entry.source)))]
}

/** Which axis each entry plots against by entry ID, `0` for the left and `1` for the right. */
export function chartAxisIndexes(entries: readonly DataEntry[]): Map<string, 0 | 1> {
  const groups = chartUnitGroups(entries)
  return new Map(
    entries.map((entry) => [entry.id, groups.indexOf(dataUnitGroup(entry.source)) === 1 ? 1 : 0]),
  )
}

/** Whether a chart plotting `entries` has room for `sources` too, which it does unless they
bring its unit groups past one per axis. */
export function chartAccepts(entries: readonly DataEntry[], sources: readonly DataSource[]) {
  const groups = new Set(chartUnitGroups(entries))
  for (const source of sources) {
    groups.add(dataUnitGroup(source))
  }

  return groups.size <= chartAxisLimit
}

/** The name an axis of `group` takes when its own unit text is blank. Particle values name the
units their fields declare, `derived`, and a known unit names itself. A count names the interval it
counts over, which the chart's buckets decide. */
export function chartAxisName(group: DataUnitGroup | undefined, derived: string): string {
  switch (group) {
    case 'bytes':
      return 'Bytes'
    case 'percent':
      return '%'
    case 'seconds':
      return 'Seconds'
    case 'count':
      return 'Count'
    case 'unknown':
    case undefined:
      return derived
  }
}

/** `value` as an axis of `group` labels it, bytes scaled to a readable binary unit, which changes
the display and not the dimension. */
export function formatChartValue(
  group: DataUnitGroup | undefined,
  value: number,
  decimals: number,
): string {
  switch (group) {
    case 'bytes':
      return formatByteSize(value)
    case 'percent':
      return `${formatNumber(value, decimals)}%`
    case 'seconds':
      return formatSeconds(value)
    default:
      return formatNumber(value, decimals)
  }
}

/** The shape `entry` draws in: its chosen one, or bars for a total over each interval, since a bar
spans the interval it counts, and a line for everything else. */
export function chartSeriesType(widget: ChartWidget, entry: DataEntry): ChartWidgetSeriesType {
  return (
    widget.seriesTypes[entry.id] ??
    (dataCapabilities(entry.source).semantics === 'total' ? 'bar' : 'line')
  )
}

import { dataCapabilities, dataUnitGroup } from '@/data-sources'
import type { DataEntry, DataSource, DataUnitGroup } from '@/data-sources'
import { formatByteSize, formatNumber, formatSeconds } from '@/utilities'
import type { ChartWidget, ChartWidgetSeriesType } from '@/workspace'

/** The most unit groups one chart plots, one on each side. */
export const chartAxisLimit = 2

/** What one axis plots: a unit group, or the unit particle fields declare, which keeps fields
declaring different units apart where their group alone would join them. */
export type ChartAxisGroup = DataUnitGroup | `declared:${string}`

/** The unit each entry's particle field declares, by entry ID. An entry missing from it declares
none, as every non-particle entry. */
export type ChartDeclaredUnits = ReadonlyMap<string, string>

const noDeclaredUnits: ChartDeclaredUnits = new Map()

function axisGroupOf(entry: DataEntry, declared: ChartDeclaredUnits): ChartAxisGroup {
  const unit = declared.get(entry.id)
  return unit == null ? dataUnitGroup(entry.source) : `declared:${unit}`
}

/** The axis groups `entries` plot, in the order their first entry appears, which is the order the
axes take them: the first on the left, the second on the right. */
export function chartUnitGroups(
  entries: readonly DataEntry[],
  declared: ChartDeclaredUnits = noDeclaredUnits,
): ChartAxisGroup[] {
  return [...new Set(entries.map((entry) => axisGroupOf(entry, declared)))]
}

/** Which axis each entry plots against by entry ID, `0` for the left and `1` for the right. Groups
past the second share the right axis, as only fields declaring a third unit bring one. */
export function chartAxisIndexes(
  entries: readonly DataEntry[],
  declared: ChartDeclaredUnits = noDeclaredUnits,
): Map<string, 0 | 1> {
  const groups = chartUnitGroups(entries, declared)
  return new Map(
    entries.map((entry) => [entry.id, groups.indexOf(axisGroupOf(entry, declared)) >= 1 ? 1 : 0]),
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

/** The name an axis of `group` takes when its own unit text is blank. Particle fields name the
unit they declare and a known unit names itself, while values of no known unit leave it blank. A
count names the interval it counts over, which the chart's buckets decide. */
export function chartAxisName(group: ChartAxisGroup | undefined): string {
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
      return ''
    default:
      return group.slice('declared:'.length)
  }
}

/** `value` as an axis of `group` labels it, bytes scaled to a readable binary unit, which changes
the display and not the dimension. */
export function formatChartValue(
  group: ChartAxisGroup | undefined,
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

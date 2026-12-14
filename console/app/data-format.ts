import { formatChartValue } from '@/chart-entries'
import type { DataUnitGroup } from '@/data-sources'
import { formatParticleValue } from '@/particle-values'

/** `value` as a meter or a table cell reads it. A number of a known unit carries that unit,
scaled with it, such as `1.5 KiB`. `unit` follows the value when set, the way a particle field's
declared unit does. */
export function formatDataValue(
  value: unknown,
  group: DataUnitGroup,
  decimals: number,
  unit = '',
): string {
  const read =
    group === 'unknown' || typeof value !== 'number'
      ? formatParticleValue(value, decimals)
      : formatChartValue(group, value, decimals)
  return unit === '' ? read : `${read} ${unit}`
}

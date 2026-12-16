import { computed, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useEngine } from '@/api/engine'
import type { RecordFieldStatistics } from '@/api/records'
import {
  type ComponentAddressResolver,
  type DataReading,
  dataReading,
  type DataSeries,
  dataStatistics,
  type FilterAddressResolver,
  type ParticleFieldTotals,
  useDataSeries,
  useParticleFieldTotals,
} from '@/data-loading'
import {
  type DataCapabilities,
  dataCapabilities,
  type DataEntry,
  type DataSource,
  type ParticleDataSource,
} from '@/data-sources'
import { type StatisticsSpan, statisticsSpans } from '@/statistics-span'
import { duration } from '@/time'
import type { TableWidgetStatistic } from '@/workspace'

/** The column header of each statistic. */
export const tableStatisticNames: Record<TableWidgetStatistic, string> = {
  average: 'Average',
  minimum: 'Minimum',
  maximum: 'Maximum',
  total: 'Total',
}

/** One row of a table: an entry, or one connection of a particle entry reading every connection
it finds several of. */
export type DataTableRow = {
  key: string
  entry: DataEntry
  /** What the row reads, a split particle entry's narrowed to the row's connection. */
  source: DataSource
  /** The connection a split row stands for, `null` for records naming none. Unset when the row is
  the whole entry. */
  split?: { connection: string | null }
  /** The reading "Now" shows, `null` for a particle row, which reads its own latest particle. */
  now: DataReading | null
  statistics: Partial<Record<TableWidgetStatistic, number>>
  /** Why each statistic asked for that the row cannot show is missing. */
  missing: Partial<Record<TableWidgetStatistic, string>>
}

/** Why `capabilities` rule out `statistic`, or `null` where they support it. */
export function unsupportedStatisticReason(
  statistic: TableWidgetStatistic,
  capabilities: DataCapabilities,
): string | null {
  if (capabilities.statistics.includes(statistic)) {
    return null
  }

  if (statistic === 'total') {
    return capabilities.semantics === 'gauge'
      ? 'A level does not add up over time.'
      : 'A ratio does not add up over time.'
  }

  return capabilities.semantics === 'total'
    ? `A total has no ${statistic} over one span.`
    : `This history keeps no ${statistic}.`
}

type RowStatistics = Pick<DataTableRow, 'statistics' | 'missing'>

/** Each of `asked` that `series` gives, or why it cannot. A total over a span holding no records is
zero, the one statistic an empty span answers. */
export function seriesStatistics(
  source: DataSource,
  series: DataSeries | undefined,
  asked: readonly TableWidgetStatistic[],
): RowStatistics {
  const capabilities = dataCapabilities(source)
  const result: RowStatistics = { statistics: {}, missing: {} }
  if (series == null) {
    return result
  }

  const computed = dataStatistics(series, capabilities)
  for (const statistic of asked) {
    const unsupported = unsupportedStatisticReason(statistic, capabilities)
    if (unsupported != null) {
      result.missing[statistic] = unsupported
    } else if (!series.available) {
      result.missing[statistic] = 'Nothing measures this here.'
    } else if (computed[statistic] != null) {
      result.statistics[statistic] = computed[statistic]
    } else if (series.points.length === 0) {
      result.missing[statistic] = 'Nothing was measured over the span.'
    } else {
      result.missing[statistic] = `This history keeps no ${statistic} for part of the span.`
    }
  }

  return result
}

/** Each of `asked` that a particle field's `statistics` give, or why it cannot. */
export function fieldStatistics(
  source: ParticleDataSource,
  statistics: RecordFieldStatistics | null,
  asked: readonly TableWidgetStatistic[],
): RowStatistics {
  const capabilities = dataCapabilities(source)
  const result: RowStatistics = { statistics: {}, missing: {} }
  for (const statistic of asked) {
    const unsupported = unsupportedStatisticReason(statistic, capabilities)
    if (unsupported != null) {
      result.missing[statistic] = unsupported
    } else if (source.field == null) {
      result.missing[statistic] = 'Statistics need a field to read.'
    } else if (statistics == null || statistics.count === 0) {
      result.missing[statistic] = 'The field held no numbers over the span.'
    } else {
      const value =
        statistic === 'average'
          ? statistics.sum / statistics.count
          : statistic === 'minimum'
            ? statistics.minimum
            : statistics.maximum
      if (value == null) {
        result.missing[statistic] = 'The field held no numbers over the span.'
      } else {
        result.statistics[statistic] = value
      }
    }
  }

  return result
}

/** The field statistics of every given connection's records together. */
export function combinedFieldStatistics(
  totals: readonly ParticleFieldTotals[],
): RecordFieldStatistics | null {
  const fields = totals.flatMap(({ totals }) => (totals.field == null ? [] : [totals.field]))
  if (fields.length === 0) {
    return null
  }

  const extremes = (pick: 'minimum' | 'maximum', choose: (...values: number[]) => number) => {
    const values = fields.flatMap((field) => (field[pick] == null ? [] : [field[pick]]))
    return values.length === 0 ? null : choose(...values)
  }

  return {
    count: fields.reduce((sum, field) => sum + field.count, 0),
    sum: fields.reduce((sum, field) => sum + field.sum, 0),
    minimum: extremes('minimum', Math.min),
    maximum: extremes('maximum', Math.max),
  }
}

/** The connections a particle entry reading every connection splits into: those its type
declares and those its records name, `null` last for records naming none. One source or none
leaves the entry whole. */
export function particleSplit(
  declared: readonly string[],
  totals: readonly ParticleFieldTotals[],
): (string | null)[] {
  const named = [...declared]
  for (const { connection } of totals) {
    if (connection != null && !named.includes(connection)) {
      named.push(connection)
    }
  }

  const unattributed = totals.some(({ connection }) => connection == null)
  const split = unattributed ? [...named, null] : named
  return split.length > 1 ? split : []
}

/** The rows of a table showing `entries`: each entry's "Now" over the trailing `over`
milliseconds and its `statistics` over `span`. */
export function useDataTable(options: {
  entries: MaybeRefOrGetter<readonly DataEntry[]>
  statistics: MaybeRefOrGetter<readonly TableWidgetStatistic[]>
  span: MaybeRefOrGetter<StatisticsSpan>
  over: MaybeRefOrGetter<number>
  resolveAddress: (address: AddressSelector | null | undefined) => AddressSelector | null
  resolveFilter?: FilterAddressResolver
  resolveComponent?: ComponentAddressResolver
}) {
  const engine = useEngine()

  const now = useDataSeries({
    entries: options.entries,
    range: () => ({ mode: 'live', span: toValue(options.over) }),
    resolveFilter: options.resolveFilter,
    resolveComponent: options.resolveComponent,
  })

  const history = useDataSeries({
    entries: options.entries,
    range: () => ({
      mode: 'live',
      span: duration(statisticsSpans[toValue(options.span)].hours, 'h').asMilliseconds(),
    }),
    resolveFilter: options.resolveFilter,
    resolveComponent: options.resolveComponent,
  })

  const fieldTotals = useParticleFieldTotals({
    entries: options.entries,
    span: options.span,
    resolve: options.resolveAddress,
  })

  /** The connections `source`'s particle type declares, where its address names one component. */
  function declaredConnections(source: ParticleDataSource): string[] {
    const address = options.resolveAddress(source.address)?.toString()
    if (address == null) {
      return []
    }

    return (
      engine.components.get(address)?.particles.find((type) => type.type === source.type)
        ?.connections ?? []
    )
  }

  function particleRows(entry: DataEntry, source: ParticleDataSource): DataTableRow[] {
    const asked = toValue(options.statistics)
    const totals = fieldTotals.totals.value.get(entry.id) ?? []
    const split =
      source.connection.kind === 'all' ? particleSplit(declaredConnections(source), totals) : []

    if (split.length === 0) {
      const reading =
        source.connection.kind === 'unattributed'
          ? totals.filter(({ connection }) => connection == null)
          : totals
      return [
        {
          key: entry.id,
          entry,
          source,
          now: null,
          ...fieldStatistics(source, combinedFieldStatistics(reading), asked),
        },
      ]
    }

    return split.map((connection) => {
      const narrowed: ParticleDataSource = {
        ...source,
        connection:
          connection == null ? { kind: 'unattributed' } : { kind: 'named', name: connection },
      }
      const own = totals.filter((item) => item.connection === connection)
      return {
        key: `${entry.id}|${connection ?? ''}`,
        entry,
        source: narrowed,
        split: { connection },
        now: null,
        ...fieldStatistics(narrowed, combinedFieldStatistics(own), asked),
      }
    })
  }

  const rows = computed(() => {
    const windowStart = Date.now() - toValue(options.over)
    const asked = toValue(options.statistics)
    return toValue(options.entries).flatMap((entry): DataTableRow[] => {
      const { source } = entry
      if (source.kind === 'particle') {
        return particleRows(entry, source)
      }

      return [
        {
          key: entry.id,
          entry,
          source,
          now: dataReading(source, now.series.value.get(entry.id), windowStart),
          ...seriesStatistics(source, history.series.value.get(entry.id), asked),
        },
      ]
    })
  })

  const isLoading = computed(
    () => now.isLoading.value || history.isLoading.value || fieldTotals.isLoading.value,
  )

  return { rows, isLoading }
}

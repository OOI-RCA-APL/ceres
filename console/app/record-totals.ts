import { computed, toValue } from 'vue'
import type { MaybeRefOrGetter } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { EngineMetrics } from '@/api/engine-metrics'
import type { RecordCount, RecordCountBucket } from '@/api/records'
import { defaultSeriesColor } from '@/chart'
import { duration } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

/** What a record chart measures: how many records, or about how many bytes they take. */
export type RecordChartMeasure = 'count' | 'size'

/** A kind of stored record, named as its table is. */
export type RecordKind = 'messages' | 'particles' | 'alerts' | 'logs'

/** Every kind in the order the charts stack them, each with its label and a color of its own so
the same kind reads the same in every chart. */
export const recordKinds: { kind: RecordKind; name: string; color: () => string }[] = [
  { kind: 'messages', name: 'Messages', color: () => defaultSeriesColor(0) },
  { kind: 'particles', name: 'Particles', color: () => defaultSeriesColor(1) },
  { kind: 'alerts', name: 'Alerts', color: () => defaultSeriesColor(2) },
  { kind: 'logs', name: 'Logs', color: () => defaultSeriesColor(3) },
]

export type RecordCountFilter = {
  after?: string
  address?: AddressSelector
}

/** Count every kind per `every` bucket in one round of requests. */
export function useRecordCounter() {
  const engine = useEngine()
  return async function countAll(
    every: RecordCountBucket,
    filter: RecordCountFilter,
  ): Promise<Record<RecordKind, RecordCount[]>> {
    const [messages, particles, alerts, logs] = await Promise.all([
      engine.messages.countEvery(every, filter),
      engine.particles.countEvery(every, filter),
      engine.alerts.countEvery(every, filter),
      engine.logs.countEvery(every, filter),
    ])
    return { messages, particles, alerts, logs }
  }
}

/** Format `value` as `measure` reads it, in records or in bytes. */
export function formatRecordMeasure(measure: RecordChartMeasure, value: number): string {
  return measure === 'size' ? formatByteSize(value) : formatNumber(value, 0)
}

/** How many records of each kind are stored, and about how many bytes a row of each takes.

The totals come from the hourly rollup in month buckets, so they cost a few rows per month of
history. They are fetched only while `needed`. Where a table reports no row count, as on SQLite,
its rows are sized from the whole database's average.
*/
export function useStoredRecords(
  metrics: MaybeRefOrGetter<EngineMetrics | null>,
  needed: MaybeRefOrGetter<boolean>,
) {
  const countAll = useRecordCounter()
  const query = useQuery({
    queryKey: ['record-counts', 'stored'],
    queryFn: () => countAll('month', {}),
    enabled: computed(() => toValue(needed)),
    refetchInterval: duration(1, 'm').asMilliseconds(),
  })

  const totals = computed((): Record<RecordKind, number> | null => {
    const stored = query.data.value
    if (stored == null) {
      return null
    }

    const sum = (counts: RecordCount[]) => counts.reduce((total, count) => total + count.count, 0)
    return {
      messages: sum(stored.messages),
      particles: sum(stored.particles),
      alerts: sum(stored.alerts),
      logs: sum(stored.logs),
    }
  })

  function tableOf(kind: RecordKind) {
    return toValue(metrics)?.tables.find((table) => table.name === kind) ?? null
  }

  const databaseAverage = computed(() => {
    const current = toValue(metrics)
    const stored = totals.value
    if (current == null || stored == null) {
      return null
    }

    const rows = recordKinds.reduce((sum, { kind }) => sum + stored[kind], 0)
    return rows > 0 ? current.database_size / rows : null
  })

  /** About how many bytes one row of `kind` takes, from its table's size where it reports one. */
  function rowSize(kind: RecordKind): number {
    const table = tableOf(kind)
    if (table?.rows != null && table.rows > 0) {
      return table.bytes / table.rows
    }

    return databaseAverage.value ?? 0
  }

  /** About how many bytes every stored record of `kind` takes, its table's own size where the
  database reports one. */
  function storedSize(kind: RecordKind): number | null {
    const table = tableOf(kind)
    if (table != null) {
      return table.bytes
    }

    const total = totals.value?.[kind]
    return total == null ? null : total * rowSize(kind)
  }

  return { totals, rowSize, storedSize, isLoading: query.isLoading }
}

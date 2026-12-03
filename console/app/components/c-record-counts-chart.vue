<script lang="ts" setup>
import { computed } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { EngineMetrics } from '@/api/engine-metrics'
import type { RecordCount, RecordCountBucket } from '@/api/records'
import type { Option } from '@/chart'
import { usePreferences } from '@/preferences'
import { statisticsSpanStart, statisticsSpans } from '@/statistics-span'
import { duration } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

/** What the bars measure: how many records each bucket holds, or about how many bytes. */
export type RecordChartMeasure = 'count' | 'size'

const {
  address = null,
  measure = 'count',
  metrics = null,
} = defineProps<{
  /** Counts only these components' records, every component's when `null`. */
  address?: AddressSelector | null
  measure?: RecordChartMeasure
  /** The table sizes a `size` measure estimates from. */
  metrics?: EngineMetrics | null
}>()

const engine = useEngine()
const preferences = usePreferences()

type RecordCountFilter = {
  after?: ReturnType<typeof statisticsSpanStart>
  address?: AddressSelector
}

async function countAll(every: RecordCountBucket, filter: RecordCountFilter) {
  const [messages, particles, alerts, logs] = await Promise.all([
    engine.messages.countEvery(every, filter),
    engine.particles.countEvery(every, filter),
    engine.alerts.countEvery(every, filter),
    engine.logs.countEvery(every, filter),
  ])
  return { messages, particles, alerts, logs }
}

type RecordKind = keyof Awaited<ReturnType<typeof countAll>>

const kinds: { kind: RecordKind; name: string }[] = [
  { kind: 'messages', name: 'Messages' },
  { kind: 'particles', name: 'Particles' },
  { kind: 'alerts', name: 'Alerts' },
  { kind: 'logs', name: 'Logs' },
]

const query = useQuery({
  queryKey: computed(() => [
    'record-counts',
    address?.toString() ?? null,
    preferences.statisticsSpan,
  ]),
  queryFn: () => {
    const span = preferences.statisticsSpan
    return countAll(statisticsSpans[span].bucket, {
      after: statisticsSpanStart(span),
      ...(address == null ? {} : { address }),
    })
  },
  refetchInterval: duration(1, 'm').asMilliseconds(),
  placeholderData: (previous) => previous,
})

/** Whether some kind's table reports no row count, as on SQLite, so its rows are sized from the
whole database's average. */
const needsDatabaseAverage = $computed(
  () =>
    measure === 'size' &&
    kinds.some(({ kind }) => {
      const table = metrics?.tables.find((candidate) => candidate.name === kind)
      return table?.rows == null || table.rows <= 0
    }),
)

// Every record ever stored, which the whole database's size divides into an average row. Read
// from the hourly rollup in month buckets, so it costs a few rows per month of history.
const storedQuery = useQuery({
  queryKey: ['record-counts', 'stored'],
  queryFn: () => countAll('month', {}),
  enabled: computed(() => needsDatabaseAverage),
  refetchInterval: duration(5, 'm').asMilliseconds(),
})

const databaseAverage = $computed(() => {
  const stored = storedQuery.data.value
  if (metrics == null || stored == null) {
    return null
  }

  const rows = kinds.reduce(
    (sum, { kind }) => sum + stored[kind].reduce((total, count) => total + count.count, 0),
    0,
  )
  return rows > 0 ? metrics.database_size / rows : null
})

/** About how many bytes one row of `kind` takes, from its table's size where it reports one. */
function rowSize(kind: RecordKind): number {
  const table = metrics?.tables.find((candidate) => candidate.name === kind)
  if (table?.rows != null && table.rows > 0) {
    return table.bytes / table.rows
  }

  return databaseAverage ?? 0
}

/** One bar per bucket. Log counts come one per level and add up into their bucket. */
function bars(kind: RecordKind, counts: RecordCount[]): [string, number][] {
  const scale = measure === 'size' ? rowSize(kind) : 1
  const totals = new Map<string, number>()
  for (const count of counts) {
    totals.set(count.start, (totals.get(count.start) ?? 0) + count.count * scale)
  }

  return [...totals]
}

/** One stacked bar series per kind. */
const series = $computed(() => {
  const counts = query.data.value
  if (counts == null) {
    return []
  }

  return kinds
    .map(({ kind, name }) => ({ name, data: bars(kind, counts[kind]) }))
    .filter((line) => line.data.length > 0)
})

function format(value: number) {
  return measure === 'size' ? formatByteSize(value) : formatNumber(value, 0)
}

const option: Option = $computed(() => ({
  animation: false,
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value: unknown) =>
      typeof value === 'number' ? `${measure === 'size' ? '~' : ''}${format(value)}` : '',
  },
  xAxis: { type: 'time' },
  yAxis: {
    type: 'value',
    min: 0,
    axisLabel: { formatter: format },
  },
  series: series.map((line) => ({ ...line, type: 'bar', stack: 'records' })),
}))

const chartRef = $ref<{ setOption: (option: Option) => void } | null>(null)

defineExpose({
  /** Shows only the series named `shown`. The legend still toggles the rest back on, since the
  selection lives in the chart rather than the option. */
  show(shown: string) {
    const selected = Object.fromEntries(series.map((line) => [line.name, line.name === shown]))
    chartRef?.setOption({ legend: { selected } })
  },
})
</script>

<template>
  <c-chart ref="chartRef" height="240px" :loading="query.isLoading.value" :option />
</template>

<script lang="ts" setup>
import { computed } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import type { EngineMetrics } from '@/api/engine-metrics'
import type { RecordCount } from '@/api/records'
import type { Option } from '@/chart'
import { usePreferences } from '@/preferences'
import {
  formatRecordMeasure,
  recordKinds,
  useRecordCounter,
  useStoredRecords,
} from '@/record-totals'
import type { RecordChartMeasure, RecordKind } from '@/record-totals'
import { statisticsSpanStart, statisticsSpans } from '@/statistics-span'
import { duration } from '@/time'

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

const preferences = usePreferences()
const countAll = useRecordCounter()
const stored = useStoredRecords(
  () => metrics,
  () => measure === 'size',
)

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

/** One bar per bucket. Log counts come one per level and add up into their bucket. */
function bars(kind: RecordKind, counts: RecordCount[]): [string, number][] {
  const scale = measure === 'size' ? stored.rowSize(kind) : 1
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

  return recordKinds
    .map(({ kind, name, color }) => ({ name, color: color(), data: bars(kind, counts[kind]) }))
    .filter((line) => line.data.length > 0)
})

const format = (value: number) => formatRecordMeasure(measure, value)

const option: Option = $computed(() => ({
  animation: false,
  // The time labels sit inside the grid, so the gap a chart keeps below them goes unused.
  grid: { bottom: 4 },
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

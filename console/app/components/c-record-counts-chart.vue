<script lang="ts" setup>
import { computed } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { RecordCount } from '@/api/records'
import type { Option } from '@/chart'
import { usePreferences } from '@/preferences'
import { statisticsSpanStart, statisticsSpans } from '@/statistics-span'
import { duration } from '@/time'
import { formatNumber } from '@/utilities'

const { address = null } = defineProps<{
  /** Counts only these components' records, every component's when `null`. */
  address?: AddressSelector | null
}>()

const engine = useEngine()
const preferences = usePreferences()

const query = useQuery({
  queryKey: computed(() => [
    'record-counts',
    address?.toString() ?? null,
    preferences.statisticsSpan,
  ]),
  queryFn: async () => {
    const span = preferences.statisticsSpan
    const every = statisticsSpans[span].bucket
    const filter = {
      after: statisticsSpanStart(span),
      ...(address == null ? {} : { address }),
    }
    const [messages, particles, alerts, logs] = await Promise.all([
      engine.messages.countEvery(every, filter),
      engine.particles.countEvery(every, filter),
      engine.alerts.countEvery(every, filter),
      engine.logs.countEvery(every, filter),
    ])
    return { messages, particles, alerts, logs }
  },
  refetchInterval: duration(1, 'm').asMilliseconds(),
  placeholderData: (previous) => previous,
})

const points = (counts: RecordCount[]) => counts.map((count) => [count.start, count.count])

/** Log counts come one per level, summed here into one per bucket. */
function totalByStart(counts: RecordCount[]): [string, number][] {
  const totals = new Map<string, number>()
  for (const count of counts) {
    totals.set(count.start, (totals.get(count.start) ?? 0) + count.count)
  }

  return [...totals]
}

/** One stacked bar series per kind. */
const series = $computed(() => {
  const counts = query.data.value
  if (counts == null) {
    return []
  }

  return [
    { name: 'Messages', data: points(counts.messages) },
    { name: 'Particles', data: points(counts.particles) },
    { name: 'Alerts', data: points(counts.alerts) },
    { name: 'Logs', data: totalByStart(counts.logs) },
  ].filter((line) => line.data.length > 0)
})

const option: Option = $computed(() => ({
  animation: false,
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value: unknown) => (typeof value === 'number' ? formatNumber(value, 0) : ''),
  },
  xAxis: { type: 'time' },
  yAxis: {
    type: 'value',
    min: 0,
    axisLabel: { formatter: (value: number) => formatNumber(value, 0) },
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

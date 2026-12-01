<script lang="ts" setup>
import { groupBy, upperFirst } from 'lodash-es'
import { computed } from 'vue'

import type { AddressSelector } from '@/api/address'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { RecordCount, RecordCountBucket } from '@/api/records'
import type { Option } from '@/chart'
import { duration, utc } from '@/time'
import { formatNumber } from '@/utilities'

const { address = null } = defineProps<{
  /** Counts only these components' records, every component's when `null`. */
  address?: AddressSelector | null
}>()

const engine = useEngine()

type Span = { label: string; every: RecordCountBucket; days: number }
const spans: Span[] = [
  { label: 'Day', every: 'hour', days: 1 },
  { label: 'Month', every: 'day', days: 30 },
  { label: 'Year', every: 'month', days: 365 },
]

let spanLabel = $ref('Month')
const span = $computed(() => spans.find((candidate) => candidate.label === spanLabel) ?? spans[1]!)

const query = useQuery({
  queryKey: computed(() => ['record-counts', address?.toString() ?? null, span.every, span.days]),
  queryFn: async () => {
    const filter = {
      after: utc().subtract(duration(span.days, 'd')).format(),
      ...(address == null ? {} : { address }),
    }
    const [messages, particles, alerts, logs] = await Promise.all([
      engine.messages.countEvery(span.every, filter),
      engine.particles.countEvery(span.every, filter),
      engine.alerts.countEvery(span.every, filter),
      engine.logs.countEvery(span.every, filter),
    ])
    return { messages, particles, alerts, logs }
  },
  refetchInterval: duration(1, 'm').asMilliseconds(),
  placeholderData: (previous) => previous,
})

const points = (counts: RecordCount[]) => counts.map((count) => [count.start, count.count])

/** One stacked bar series per kind, log entries one per level. */
const series = $computed(() => {
  const counts = query.data.value
  if (counts == null) {
    return []
  }

  const levels = groupBy(counts.logs, (count) => count.level ?? 'info')
  return [
    { name: 'Messages', data: points(counts.messages) },
    { name: 'Particles', data: points(counts.particles) },
    { name: 'Alerts', data: points(counts.alerts) },
    ...Object.entries(levels).map(([level, entries]) => ({
      name: `${upperFirst(level)} Logs`,
      data: points(entries),
    })),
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
  /** Shows only the series whose names `shown` accepts. The legend still toggles the rest back
  on, since the selection lives in the chart rather than the option. */
  show(shown: (name: string) => boolean) {
    const selected = Object.fromEntries(series.map((line) => [line.name, shown(line.name)]))
    chartRef?.setOption({ legend: { selected } })
  },
})
</script>

<template>
  <div class="flex flex-col gap-1">
    <div class="flex justify-end px-2">
      <c-select-menu
        v-model="spanLabel"
        :items="spans.map((candidate) => candidate.label)"
        :search-input="false"
        size="xs"
        variant="ghost"
      />
    </div>
    <c-chart ref="chartRef" height="240px" :loading="query.isLoading.value" :option />
  </div>
</template>

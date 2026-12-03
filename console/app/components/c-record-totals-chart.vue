<script lang="ts" setup>
import type { EngineMetrics } from '@/api/engine-metrics'
import type { Option } from '@/chart'
import { formatRecordMeasure, recordKinds, useStoredRecords } from '@/record-totals'
import type { RecordChartMeasure } from '@/record-totals'

const { measure = 'count', metrics = null } = defineProps<{
  measure?: RecordChartMeasure
  /** The table sizes a `size` measure reads. */
  metrics?: EngineMetrics | null
}>()

const stored = useStoredRecords(
  () => metrics,
  () => true,
)

/** One bar per kind, what is stored of it now. */
const bars = $computed(() =>
  recordKinds.map(({ kind, name, color }) => ({
    name,
    value: measure === 'size' ? (stored.storedSize(kind) ?? 0) : (stored.totals.value?.[kind] ?? 0),
    itemStyle: { color: color() },
  })),
)

const format = (value: number) => formatRecordMeasure(measure, value)

const option: Option = $computed(() => ({
  animation: false,
  legend: { show: false },
  // No legend above and the selects right below, so the plot takes the room both would reserve.
  grid: { top: 16, bottom: 4 },
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value: unknown) => (typeof value === 'number' ? format(value) : ''),
  },
  xAxis: { type: 'category', data: bars.map((bar) => bar.name) },
  yAxis: {
    type: 'value',
    min: 0,
    axisLabel: { formatter: format },
  },
  series: [{ name: measure === 'size' ? 'Size' : 'Records', type: 'bar', data: bars }],
}))
</script>

<!-- What the database holds of each kind of record now, side by side. -->
<template>
  <c-chart height="240px" :loading="stored.isLoading.value" :option />
</template>

<script lang="ts" setup>
import type { EngineDisk, EngineMetricsHistory } from '@/api/engine-metrics'
import type { Option } from '@/chart'
import { oneValuePerInstant } from '@/chart'
import { formatByteSize } from '@/utilities'

const { history } = defineProps<{ history: EngineMetricsHistory | null }>()

/** One line per mount of the space used on it: stored periods, then each live measurement. */
const lines = $computed(() => {
  const points = new Map<string, [string, number][]>()
  const add = (timestamp: string, disks: EngineDisk[]) => {
    for (const disk of disks) {
      const line = points.get(disk.mount_point) ?? []
      line.push([timestamp, disk.used])
      points.set(disk.mount_point, line)
    }
  }

  for (const summary of history?.stored ?? []) {
    add(summary.timestamp, summary.disks)
  }
  for (const metrics of history?.live ?? []) {
    add(metrics.timestamp, metrics.disks)
  }

  return [...points].map(([mount, line]) => ({ mount, data: oneValuePerInstant(line) }))
})

const option: Option = $computed(() => ({
  animation: false,
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value: unknown) => (typeof value === 'number' ? formatByteSize(value) : ''),
  },
  xAxis: { type: 'time' },
  yAxis: {
    type: 'value',
    scale: true,
    axisLabel: { formatter: formatByteSize },
  },
  series: lines.map((line) => ({
    name: line.mount,
    type: 'line',
    showSymbol: false,
    data: line.data,
  })),
}))
</script>

<!-- How full each disk has been over the chosen span. -->
<template>
  <c-chart height="220px" :loading="history == null" :option />
</template>

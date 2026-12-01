<script lang="ts" setup>
import type { EngineMetricsHistory, EngineUsage } from '@/api/engine-metrics'
import type { Option } from '@/chart'
import { oneValuePerInstant } from '@/chart'
import { formatByteSize } from '@/utilities'

const { history, resource } = defineProps<{
  history: EngineMetricsHistory | null
  resource: 'cpu' | 'memory'
}>()

type Point = [time: string, value: number]

/** One line per user of the resource: stored averages, then each live measurement after them. */
const lines = $computed(() => {
  const engine: Point[] = []
  const server: Point[] = []
  const system: Point[] = []
  for (const summary of history?.stored ?? []) {
    const cpu = resource === 'cpu'
    engine.push([summary.timestamp, (cpu ? summary.process_cpu : summary.process_memory).average])
    system.push([summary.timestamp, (cpu ? summary.system_cpu : summary.system_memory).average])
    const database = cpu ? summary.database_cpu : summary.database_memory
    if (database != null) {
      server.push([summary.timestamp, database.average])
    }
  }

  const value = (usage: EngineUsage) => (resource === 'cpu' ? usage.cpu : usage.memory)
  for (const metrics of history?.live ?? []) {
    engine.push([metrics.timestamp, value(metrics.process)])
    system.push([metrics.timestamp, value(metrics.system)])
    if (metrics.database_server != null) {
      server.push([metrics.timestamp, value(metrics.database_server)])
    }
  }

  return [
    { name: 'Engine', data: oneValuePerInstant(engine) },
    { name: 'Database Server', data: oneValuePerInstant(server) },
    { name: 'System', data: oneValuePerInstant(system) },
  ].filter((line) => line.data.length > 0)
})

const format = (value: number) =>
  resource === 'cpu' ? `${value.toFixed(1)}%` : formatByteSize(value)

const option: Option = $computed(() => ({
  animation: false,
  tooltip: {
    trigger: 'axis',
    valueFormatter: (value: unknown) => (typeof value === 'number' ? format(value) : ''),
  },
  xAxis: { type: 'time' },
  yAxis: {
    type: 'value',
    min: 0,
    axisLabel: { formatter: format },
  },
  series: lines.map((line) => ({
    name: line.name,
    type: 'line',
    showSymbol: false,
    data: line.data,
  })),
}))
</script>

<template>
  <c-chart height="220px" :loading="history == null" :option />
</template>

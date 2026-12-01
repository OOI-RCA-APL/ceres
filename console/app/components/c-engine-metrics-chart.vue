<script lang="ts" setup>
import type { EngineMetricsHistory } from '@/api/engine-metrics'
import type { Option } from '@/chart'
import { defaultSeriesColor, oneValuePerInstant } from '@/chart'
import type { EngineResource } from '@/engine-usage'
import { engineUsers } from '@/engine-usage'
import { formatByteSize } from '@/utilities'

const { history, resource } = defineProps<{
  history: EngineMetricsHistory | null
  resource: EngineResource
}>()

/** One line per user of the resource: stored averages, then each live measurement after them. */
const lines = $computed(() =>
  engineUsers
    .map((user) => {
      const points: [string, number][] = []
      for (const summary of history?.stored ?? []) {
        const spread = user.stored(summary, resource)
        if (spread != null) {
          points.push([summary.timestamp, spread.average])
        }
      }

      for (const metrics of history?.live ?? []) {
        const usage = user.live(metrics)
        if (usage != null) {
          points.push([metrics.timestamp, resource === 'cpu' ? usage.cpu : usage.memory])
        }
      }

      return { user, data: oneValuePerInstant(points) }
    })
    .filter((line) => line.data.length > 0),
)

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
    name: line.user.name,
    type: 'line',
    showSymbol: false,
    color: defaultSeriesColor(line.user.series),
    data: line.data,
  })),
}))

const chartRef = $ref<{ setOption: (option: Option) => void } | null>(null)

defineExpose({
  /** Shows only the series named in `names`, or every series for `null`. The legend still
  toggles the rest back on, since the selection lives in the chart rather than the option. */
  show(names: string[] | null) {
    const selected = Object.fromEntries(
      engineUsers.map((user) => [user.name, names == null || names.includes(user.name)]),
    )
    chartRef?.setOption({ legend: { selected } })
  },
})
</script>

<template>
  <c-chart ref="chartRef" height="220px" :loading="history == null" :option />
</template>

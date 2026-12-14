<script lang="ts" setup>
import type { EngineMetricsHistory } from '@/api/engine-metrics'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import type { EngineResource } from '@/engine-usage'
import { engineUsageWidgets } from '@/engine-widgets'

const { history, resource, title } = defineProps<{
  history: EngineMetricsHistory | null
  resource: EngineResource
  title: string
}>()

const cardRef = $ref<{ showChart: () => void } | null>(null)
const chartRef = $ref<{ show: (names: string[] | null) => void } | null>(null)

function chartAlone(name: string) {
  cardRef?.showChart()
  chartRef?.show([name])
}
</script>

<template>
  <c-engine-card
    ref="cardRef"
    :title
    :widgets="(view: TableChartView) => engineUsageWidgets(title, history, resource, view)"
  >
    <template #table>
      <div class="h-[220px]">
        <c-engine-usage-table :history :resource @pick="chartAlone" />
      </div>
    </template>
    <template #chart>
      <c-engine-metrics-chart ref="chartRef" :history :resource />
    </template>
  </c-engine-card>
</template>

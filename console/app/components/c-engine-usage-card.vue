<script lang="ts" setup>
import type { EngineMetricsHistory } from '@/api/engine-metrics'
import type { EngineResource } from '@/engine-usage'
import icons from '@/icons'

type EngineUsageView = 'table' | 'chart'

const { history, resource, title } = defineProps<{
  history: EngineMetricsHistory | null
  resource: EngineResource
  title: string
}>()

let view = $ref<EngineUsageView>('table')
const chartRef = $ref<{ show: (names: string[] | null) => void } | null>(null)

const views = [
  { label: 'Table', value: 'table', icon: icons.table },
  { label: 'Chart', value: 'chart', icon: icons.chart },
]

function chartAlone(name: string) {
  view = 'chart'
  chartRef?.show([name])
}
</script>

<template>
  <section class="border-default overflow-hidden rounded-md border">
    <div class="flex items-center gap-2 px-3 pt-2">
      <c-text class="flex-1" element="h2" variant="title3">{{ title }}</c-text>
      <c-tabs
        v-model="view"
        color="neutral"
        :content="false"
        :items="views"
        size="xs"
        variant="pill"
      />
    </div>
    <!-- Both views stay rendered side by side, so the chart keeps its size and series state while
    the table shows, and the switch slides rather than remounts. -->
    <div class="overflow-hidden">
      <div
        class="flex w-[200%] transition-transform duration-300 ease-out motion-reduce:transition-none"
        :class="view === 'chart' && '-translate-x-1/2'"
      >
        <div class="h-[220px] w-1/2" :inert="view !== 'table'">
          <c-engine-usage-table :history :resource @pick="chartAlone" />
        </div>
        <div class="w-1/2" :inert="view !== 'chart'">
          <c-engine-metrics-chart ref="chartRef" :history :resource />
        </div>
      </div>
    </div>
  </section>
</template>

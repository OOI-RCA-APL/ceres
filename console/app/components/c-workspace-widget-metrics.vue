<script lang="ts" setup>
import { nextTick, watch } from 'vue'

import { Address } from '@/api/address'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import { useEngineFigures } from '@/engine-figures'
import { type MetricsWidget, resolveWidgetAddress, useWorkspace } from '@/workspace'

const { widget } = defineProps<{
  widget: MetricsWidget
}>()

const workspace = useWorkspace()
const figures = useEngineFigures()

const metrics = $computed(() => figures.metrics.value)
const history = $computed(() => figures.history.value)

// The stored view is where the widget opens. Switching here is this browser's own, until the
// settings choose again.
let view = $ref<TableChartView>(widget.view)
watch(
  () => widget.view,
  (stored) => (view = stored),
)

/** The components whose records the widget counts, every component's when null. */
const selector = $computed(() => resolveWidgetAddress(widget.address, workspace.scope))

/** The one component whose activity the widget shows, or null when it names none or several. */
const component = $computed(() => {
  try {
    const address = selector == null ? null : Address.parse(selector)
    return address == null || address.isEngine ? null : address
  } catch {
    return null
  }
})

const usageChart = $ref<{ show: (names: string[] | null) => void } | null>(null)
const recordChart = $ref<{ show: (shown: string) => Promise<void> } | null>(null)

async function chartUser(name: string) {
  view = 'chart'
  await nextTick()
  usageChart?.show([name])
}

async function chartKind(series: string) {
  view = 'chart'
  await recordChart?.show(series)
}

const switches = $computed(() => widget.shows !== 'records' && widget.shows !== 'activity')
</script>

<template>
  <div class="flex h-full flex-col overflow-auto">
    <div v-if="switches" class="flex shrink-0 justify-end px-2 pt-1">
      <c-table-chart-toggle v-model="view" />
    </div>
    <c-table-chart-slide v-if="widget.shows === 'cpu' || widget.shows === 'memory'" v-model="view">
      <template #table>
        <c-engine-usage-table :history :resource="widget.shows" @pick="chartUser" />
      </template>
      <template #chart>
        <c-engine-metrics-chart ref="usageChart" :history :resource="widget.shows" />
      </template>
    </c-table-chart-slide>
    <c-table-chart-slide v-else-if="widget.shows === 'disks'" v-model="view">
      <template #table>
        <c-engine-disks-table :metrics />
      </template>
      <template #chart>
        <c-engine-disks-chart :history />
      </template>
    </c-table-chart-slide>
    <c-table-chart-slide v-else-if="widget.shows === 'database'" v-model="view">
      <template #table>
        <c-engine-database-table :metrics @pick="chartKind" />
      </template>
      <template #chart>
        <c-record-chart ref="recordChart" :metrics />
      </template>
    </c-table-chart-slide>
    <c-record-counts-chart v-else-if="widget.shows === 'records'" :address="selector" />
    <div v-else-if="component != null" class="flex flex-col gap-2 p-2">
      <c-component-metrics-tables :address="component" />
    </div>
    <c-text v-else class="p-2" variant="description">
      Choose one component in the settings to show its activity.
    </c-text>
  </div>
</template>

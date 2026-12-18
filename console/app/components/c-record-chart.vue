<script lang="ts" setup>
import { nextTick } from 'vue'

import type { EngineMetrics } from '@/api/engine-metrics'
import icons from '@/icons'
import type { RecordChartMeasure } from '@/record-totals'

const { metrics = null } = defineProps<{
  /** The table sizes the `size` measure reads. */
  metrics?: EngineMetrics | null
}>()

/** Whether the chart compares what is stored now, or stacks each bucket of the chosen span. */
type RecordChartPeriod = 'now' | 'history'

let measure = $ref<RecordChartMeasure>('count')
let period = $ref<RecordChartPeriod>('now')

const measures = [
  { label: 'Count', value: 'count', icon: icons.recordCount },
  { label: 'Size', value: 'size', icon: icons.recordSize },
]

const periods = [
  { label: 'Now', value: 'now', icon: icons.chartBar },
  { label: 'Over Time', value: 'history', icon: icons.chartTimeline },
]

const historyRef = $ref<{ show: (shown: string) => void } | null>(null)

defineExpose({
  /** Charts the kind named `shown` over time, alone. */
  async show(shown: string) {
    period = 'history'
    await nextTick()
    historyRef?.show(shown)
  },
})
</script>

<!-- The database's records as a chart, with what it measures and over which period chosen below
it. -->
<template>
  <div class="flex flex-col gap-1 pb-1">
    <c-record-totals-chart v-if="period === 'now'" :measure :metrics />
    <c-record-counts-chart v-else ref="historyRef" :measure :metrics />
    <div class="flex justify-center gap-1">
      <c-select-menu
        v-model="measure"
        aria-label="Measure"
        :icon="measure === 'size' ? icons.recordSize : icons.recordCount"
        :items="measures"
        :search-input="false"
        size="xs"
        value-key="value"
        variant="ghost"
      />
      <c-select-menu
        v-model="period"
        aria-label="Period"
        :icon="period === 'now' ? icons.chartBar : icons.chartTimeline"
        :items="periods"
        :search-input="false"
        size="xs"
        value-key="value"
        variant="ghost"
      />
    </div>
  </div>
</template>

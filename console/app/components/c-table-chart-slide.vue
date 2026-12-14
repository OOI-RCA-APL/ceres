<script lang="ts">
/** Which of the two views of a figure shows. */
export type TableChartView = 'table' | 'chart'
</script>

<script lang="ts" setup>
const view = defineModel<TableChartView>({ required: true })
</script>

<!-- Figures shown as a table or a chart, sliding between the two. Both views stay rendered side by
side, so the chart keeps its size and series state while the table shows. -->
<template>
  <div class="overflow-hidden">
    <div
      class="flex w-[200%] transition-transform duration-300 ease-out motion-reduce:transition-none"
      :class="view === 'chart' && '-translate-x-1/2'"
    >
      <div class="w-1/2" :inert="view !== 'table'">
        <slot name="table" />
      </div>
      <div class="w-1/2" :inert="view !== 'chart'">
        <slot name="chart" />
      </div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { TableChartView } from '@/components/c-table-chart-slide.vue'

const { title } = defineProps<{ title: string }>()

let view = $ref<TableChartView>('table')

defineExpose({
  showChart() {
    view = 'chart'
  },
})
</script>

<!-- A card on the Engine page that shows its figures as a table or a chart. -->
<template>
  <c-section-card :title>
    <template #actions>
      <c-table-chart-toggle v-model="view" />
    </template>
    <c-table-chart-slide v-model="view">
      <template #table>
        <slot name="table" />
      </template>
      <template #chart>
        <slot name="chart" />
      </template>
    </c-table-chart-slide>
  </c-section-card>
</template>

<script lang="ts" setup>
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import icons from '@/icons'

const view = defineModel<TableChartView>({ required: true })

const views = [
  { label: 'Table', value: 'table', icon: icons.table },
  { label: 'Chart', value: 'chart', icon: icons.chart },
]
</script>

<!-- The "Table" and "Chart" switch for a `c-table-chart-slide`. -->
<template>
  <c-tabs v-model="view" color="neutral" :content="false" :items="views" size="xs" variant="pill" />
</template>

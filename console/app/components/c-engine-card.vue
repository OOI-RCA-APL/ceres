<script lang="ts" setup>
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import icons from '@/icons'
import type { Widget } from '@/workspace'
import { useWidgetDeliveries } from '@/workspace/delivery'

const { title, widgets = null } = defineProps<{
  title: string
  /** The card as workspace widgets in `view`, which "Add To Workspace" copies. Without it the
  card offers no copy. */
  widgets?: ((view: TableChartView) => Widget[]) | null
}>()

const deliveries = useWidgetDeliveries()

const view = defineModel<TableChartView>({ default: 'table' })

defineExpose({
  showChart() {
    view.value = 'chart'
  },
})
</script>

<!-- A card on the Engine page that shows its figures as a table or a chart. -->
<template>
  <c-panel :title>
    <template #actions>
      <c-tooltip v-if="widgets != null" text="Add To Workspace">
        <c-button
          aria-label="Add To Workspace"
          color="neutral"
          :icon="icons.add"
          size="xs"
          variant="ghost"
          @click="deliveries.addToWorkspace(widgets(view))"
        />
      </c-tooltip>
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
  </c-panel>
</template>

<script lang="ts" setup>
import icons from '@/icons'

type EngineCardView = 'table' | 'chart'

const { title } = defineProps<{ title: string }>()

let view = $ref<EngineCardView>('table')

const views = [
  { label: 'Table', value: 'table', icon: icons.table },
  { label: 'Chart', value: 'chart', icon: icons.chart },
]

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
      <slot v-if="view === 'chart'" name="chart-actions" />
      <c-tabs
        v-model="view"
        color="neutral"
        :content="false"
        :items="views"
        size="xs"
        variant="pill"
      />
    </template>
    <!-- Both views stay rendered side by side, so the chart keeps its size and series state while
    the table shows, and the switch slides rather than remounts. -->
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
  </c-section-card>
</template>

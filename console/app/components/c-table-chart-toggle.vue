<script lang="ts" setup>
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import icons from '@/icons'

const view = defineModel<TableChartView>({ required: true })

const { compact = false, refusals = {} } = defineProps<{
  /** Icons alone, small enough for a widget's header. */
  compact?: boolean
  /** Why a view cannot show, which disables its switch and says why on hover. */
  refusals?: Partial<Record<TableChartView, string | null>>
}>()

const compactUi = { list: 'p-0', trigger: 'px-1 py-0.5', label: 'sr-only', leadingIcon: 'size-3' }

const views = $computed(() => [
  { label: 'Table', value: 'table', icon: icons.table, disabled: refusals.table != null },
  { label: 'Chart', value: 'chart', icon: icons.chart, disabled: refusals.chart != null },
])

const reason = $computed(() => refusals.table ?? refusals.chart ?? null)
</script>

<!-- The "Table" and "Chart" switch for a `c-table-chart-slide` or a widget's header. -->
<template>
  <c-tooltip :disabled="reason == null" :text="reason ?? ''">
    <c-tabs
      v-model="view"
      color="neutral"
      :content="false"
      :items="views"
      size="xs"
      :ui="compact ? compactUi : undefined"
      variant="pill"
    />
  </c-tooltip>
</template>

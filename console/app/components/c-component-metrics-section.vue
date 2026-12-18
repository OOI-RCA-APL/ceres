<script lang="ts" setup>
import type { Address } from '@/api/address'
import type { ComponentConnectionMetrics, ComponentRuns } from '@/api/component-metrics'
import { componentMetricsWidgets } from '@/component-widgets'
import icons from '@/icons'
import type { Widget } from '@/workspace'

const { address } = defineProps<{ address: Address }>()

const emit = defineEmits<{ create: [widgets: Widget[]] }>()

let expanded = $(defineModel<boolean>('expanded', { required: true }))

// An exposed ref arrives unwrapped on the template ref.
const tablesRef = $ref<{
  shown: { connections: ComponentConnectionMetrics[]; runs: ComponentRuns[] } | null
} | null>(null)

const widgets = $computed(() => {
  const shown = tablesRef?.shown
  return shown == null ? [] : componentMetricsWidgets(address.toString(), shown)
})
</script>

<template>
  <c-detail-section v-model:expanded="expanded" title="Metrics">
    <div class="flex flex-col gap-2 px-3">
      <div class="flex items-center justify-end gap-1">
        <c-statistics-span-select />
        <c-tooltip text="Add To Workspace">
          <c-button
            aria-label="Add To Workspace"
            color="neutral"
            :disabled="widgets.length === 0"
            :icon="icons.add"
            size="xs"
            variant="ghost"
            @click="emit('create', widgets)"
          />
        </c-tooltip>
      </div>
      <c-component-metrics-tables ref="tablesRef" :address :enabled="expanded" />
    </div>
  </c-detail-section>
</template>

<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import type { EngineMetricsHistory } from '@/api/engine-metrics'
import { defaultSeriesColor } from '@/chart'
import type { EngineResource, EngineUsageSums } from '@/engine-usage'
import { engineUsageSums } from '@/engine-usage'
import { formatByteSize } from '@/utilities'

const { history, resource } = defineProps<{
  history: EngineMetricsHistory | null
  resource: EngineResource
}>()

const rows = $computed(() => engineUsageSums(history, resource))

function format(value: number | null) {
  if (value == null) {
    return ''
  }

  return resource === 'cpu' ? `${value.toFixed(1)}%` : formatByteSize(value)
}

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

const columns: TableColumn<EngineUsageSums>[] = [
  { id: 'user', header: 'User' },
  { id: 'now', header: 'Now', meta: figure },
  { id: 'average', header: 'Average', meta: figure },
  { id: 'peak', header: 'Peak', meta: figure },
]
</script>

<template>
  <c-table :columns :data="rows">
    <template #user-cell="{ row }">
      <span class="flex items-center gap-2">
        <span
          class="size-2 rounded-full"
          :style="{ background: defaultSeriesColor(row.original.user.series) }"
        />
        {{ row.original.user.name }}
      </span>
    </template>
    <template #now-cell="{ row }">{{ format(row.original.now) }}</template>
    <template #average-cell="{ row }">{{ format(row.original.average) }}</template>
    <template #peak-cell="{ row }">{{ format(row.original.peak) }}</template>
  </c-table>
</template>

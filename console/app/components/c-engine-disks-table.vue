<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import type { EngineDisk, EngineMetrics } from '@/api/engine-metrics'
import { formatByteSize } from '@/utilities'

const { metrics } = defineProps<{ metrics: EngineMetrics | null }>()

function percent(disk: EngineDisk) {
  return disk.total <= 0 ? 0 : (100 * disk.used) / disk.total
}

// A disk this full or fuller warns, and one nearly out of room is an error.
const diskWarning = 85
const diskError = 95

function diskColor(disk: EngineDisk) {
  const share = percent(disk)
  return share >= diskError ? 'error' : share >= diskWarning ? 'warning' : 'primary'
}

// Written out so the Tailwind scanner sees each class.
const diskText = { error: 'text-error', warning: 'text-warning', primary: '' }

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

const columns: TableColumn<EngineDisk>[] = [
  { id: 'mount', header: 'Mount' },
  { id: 'used', header: 'Used', meta: figure },
  { id: 'total', header: 'Total', meta: figure },
  { id: 'share', header: 'Full', meta: { class: { td: 'w-1/3' } } },
]
</script>

<!-- Each disk the engine's files live on, how full it is. -->
<template>
  <c-table :columns :data="metrics?.disks ?? []">
    <template #mount-cell="{ row }">
      <c-text variant="mono-md">{{ row.original.mount_point }}</c-text>
    </template>
    <template #used-cell="{ row }">{{ formatByteSize(row.original.used) }}</template>
    <template #total-cell="{ row }">{{ formatByteSize(row.original.total) }}</template>
    <template #share-cell="{ row }">
      <div class="flex items-center gap-2">
        <c-progress
          class="grow"
          :color="diskColor(row.original)"
          :model-value="percent(row.original)"
          size="sm"
        />
        <span class="w-9 text-right tabular-nums" :class="diskText[diskColor(row.original)]">
          {{ percent(row.original).toFixed(0) }}%
        </span>
      </div>
    </template>
  </c-table>
</template>

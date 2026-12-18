<script lang="ts" setup>
import { useMediaQuery } from '@vueuse/core'

import type { DataTableRow } from '@/data-table'
import icons from '@/icons'
import type { TableWidget } from '@/workspace'

defineProps<{
  row: DataTableRow
  /** The row's name as the table shows it. */
  name: string
  table: TableWidget
}>()

let open = $ref(false)

// A popover beside the row leaves no room for a chart on a narrow screen, which takes a dialog.
const narrow = useMediaQuery('(max-width: 640px)')
</script>

<!-- The row's history opens beside it, and closing it unmounts the chart, which cancels its loads. -->
<template>
  <c-modal v-if="narrow" v-model:open="open" :title="name">
    <c-button
      :aria-label="`Show History of ${name}`"
      color="neutral"
      :icon="icons.chart"
      size="xs"
      square
      variant="ghost"
    />
    <template #body>
      <c-data-table-history-panel :name :row :table @close="open = false" />
    </template>
  </c-modal>
  <c-popover
    v-else
    v-model:open="open"
    :content="{ side: 'bottom', align: 'start', sideOffset: 4 }"
  >
    <c-tooltip text="Show History">
      <c-button
        :aria-label="`Show History of ${name}`"
        color="neutral"
        :icon="icons.chart"
        size="xs"
        square
        variant="ghost"
      />
    </c-tooltip>
    <template #content>
      <c-data-table-history-panel :name :row :table @close="open = false" />
    </template>
  </c-popover>
</template>

<script lang="ts" setup>
import { useRecordViewContext } from '@/record-view'

const { name, filter } = defineProps<{
  /** The column this cell belongs to, as the view's own column definitions name it. */
  name: string
  /** The field and value a right click on the cell offers to filter by, when it shows one. */
  filter?: { field: string; value: unknown }
}>()

// The cell is gone rather than blank when its column is hidden, so nothing has to be bound
// back on to the `<td>` a hidden column would otherwise leave in the row.
defineOptions({ inheritAttrs: false })

const context = useRecordViewContext()

// Carried as attributes, read once on a right click, since a menu per cell would cost every row
// of a long view. Only a plain value, which a condition can compare whole.
const filterAttributes = $computed(() => {
  const value = filter?.value
  if (
    filter == null ||
    (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
  ) {
    return {}
  }

  return { 'data-filter-field': filter.field, 'data-filter-value': JSON.stringify(value) }
})
</script>

<template>
  <!-- Exactly one element child, which is what the row's own styles size to pin its height. -->
  <td v-if="context.isColumnVisible(name)" v-bind="{ ...$attrs, ...filterAttributes }">
    <slot />
  </td>
</template>

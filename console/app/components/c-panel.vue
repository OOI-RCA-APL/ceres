<script lang="ts" setup>
const { title, divided = false } = defineProps<{
  /** Leaves the title out when unset. The header still shows for the panel's actions alone. */
  title?: string
  /** Rules the header off from a form or a list under it. A table's own header row is its rule. */
  divided?: boolean
}>()
</script>

<!-- The one bordered box of every page. Its contents run to the edges, so a table's rules meet the
border, and a form pads itself. -->
<template>
  <section class="border-default bg-card overflow-hidden rounded-md border">
    <div
      v-if="title != null || $slots.actions != null"
      class="h-panel-header flex items-center gap-2 px-3"
      :class="divided && 'border-default border-b'"
    >
      <c-text v-if="title != null" class="flex-1 truncate" element="h2" variant="title3">
        {{ title }}
      </c-text>
      <slot name="actions" />
    </div>
    <slot />
  </section>
</template>

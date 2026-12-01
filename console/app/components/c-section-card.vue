<script lang="ts" setup>
const { title } = defineProps<{ title: string }>()
</script>

<!-- A titled card of a dashboard page, such as Engine or Home's overview. Its contents run to the
card's edges so a table's rules meet the border. -->
<template>
  <section class="border-default bg-card overflow-hidden rounded-md border">
    <div class="flex h-10 items-center gap-2 px-3">
      <c-text class="flex-1" element="h2" variant="title3">{{ title }}</c-text>
      <slot name="actions" />
    </div>
    <slot />
  </section>
</template>

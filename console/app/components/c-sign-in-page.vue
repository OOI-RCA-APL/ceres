<script lang="ts" setup>
/** A lone narrow card for signing in, titled inside the card rather than in the app bar, since
nothing else on the page needs the console's page frame. */
defineProps<{
  title: string
}>()
</script>

<template>
  <div class="mx-auto mt-12 w-full max-w-sm px-4">
    <div class="rounded-lg border border-default bg-elevated">
      <div class="px-4 py-3">
        <c-text element="h1" variant="title2">{{ title }}</c-text>
      </div>
      <c-separator />
      <slot />
    </div>
    <slot name="after" />
  </div>
</template>

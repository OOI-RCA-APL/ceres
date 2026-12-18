<script lang="ts" setup>
import { watchEffect } from 'vue'

import icons from '@/icons'

const { loading } = defineProps<{ loading: boolean }>()

/** A load answering within this shows nothing, since a brief flash reads as flicker. */
const delay = 300

let isShown = $ref(false)
watchEffect((cleanup) => {
  if (!loading) {
    isShown = false
    return
  }

  const timeout = setTimeout(() => {
    isShown = true
  }, delay)
  cleanup(() => {
    clearTimeout(timeout)
  })
})
</script>

<template>
  <!-- Over its parent, which must be positioned, so what it covers keeps its layout. -->
  <div
    v-if="isShown"
    class="pointer-events-none absolute inset-0 flex items-center justify-center gap-1.5"
    role="status"
  >
    <c-icon class="size-4 animate-spin text-primary" :name="icons.loading" />
    <c-text variant="description">Loading</c-text>
  </div>
</template>

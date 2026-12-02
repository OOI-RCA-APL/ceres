<script lang="ts" setup>
import type { BreadcrumbItem } from '@nuxt/ui'
import { onBeforeUnmount, watchEffect } from 'vue'

import { usePageBar } from '@/page-bar'

const {
  title,
  trail = [],
  fill = false,
} = defineProps<{
  /** The page's own crumb in the application bar, after `trail`. */
  title?: string

  /** The crumbs above the page, each a link back up. */
  trail?: BreadcrumbItem[]

  fill?: boolean
}>()

const pageBar = usePageBar()
const owner = Symbol('page')

watchEffect(() => {
  // A page drawn inside another, such as a workspace on a component's page, has no crumb of its
  // own and leaves the trail to the page around it.
  if (title != null) {
    pageBar.show(owner, [...trail, { label: title }])
  }
})

onBeforeUnmount(() => pageBar.clear(owner))
</script>

<!-- The page's status and actions render into the application bar, which carries its trail. -->
<template>
  <div
    class="relative"
    :class="
      fill &&
      'flex min-h-[calc(var(--console-viewport-height)-var(--spacing-row)-var(--console-footer-height))] flex-col'
    "
  >
    <Teleport v-if="$slots.status != null" defer to="#console-page-status">
      <slot name="status" />
    </Teleport>
    <Teleport v-if="$slots['header-append'] != null" defer to="#console-page-actions">
      <slot name="header-append" />
    </Teleport>
    <slot />
  </div>
</template>

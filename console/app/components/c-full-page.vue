<script lang="ts" setup>
import { useDrawer } from '@/drawer'
import icons from '@/icons'

const {
  title,
  fill = false,
  noHeader = false,
  stickyTop = 0,
} = defineProps<{
  title?: string
  fill?: boolean

  /** Renders no header band at all, for a page whose chrome lives on its host. */
  noHeader?: boolean

  /** Where the header pins as the page scrolls under it.

  Defaults to the top of the window. A page nested inside another raises this by the height of the
  headers above it, so the two stack rather than overlap.
  */
  stickyTop?: number
}>()

const drawer = useDrawer()
</script>

<template>
  <div
    class="relative"
    :class="
      fill &&
      'flex min-h-[calc(var(--console-viewport-height)-var(--console-footer-height))] flex-col'
    "
  >
    <!-- The header and the rule under it travel together, so the rule does not scroll out from
    beneath the header it belongs to. Pinned rather than fixed, so a page nested in another still
    lays its header out in flow and only pins once it reaches the one above. -->
    <div v-if="!noHeader" class="sticky z-[3] bg-shell" :style="{ top: `${stickyTop}px` }">
      <div class="flex h-row items-center">
        <!-- The drawer carries the project and its own toggle, so with it closed the page's bar
        is the only way back to it. -->
        <c-button
          v-if="!drawer.isOpen"
          aria-label="Toggle Drawer"
          class="ml-2"
          color="neutral"
          :icon="icons.drawer"
          size="sm"
          variant="ghost"
          @click="drawer.toggle()"
        />
        <slot name="header-prepend" />
        <c-text v-if="title != null" class="ml-4 truncate" element="h1" variant="title2">
          {{ title }}
        </c-text>
        <slot name="header-append" />
      </div>
      <c-separator />
    </div>
    <slot />
  </div>
</template>

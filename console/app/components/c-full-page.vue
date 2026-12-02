<script lang="ts">
/** Height of the application header, which every page header pins beneath. */
export const appHeaderHeight = 50
</script>

<script lang="ts" setup>
const {
  title,
  fill = false,
  noHeader = false,
  stickyTop = appHeaderHeight,
} = defineProps<{
  title?: string
  fill?: boolean

  /** Renders no header band at all, for a page whose chrome lives on its host. */
  noHeader?: boolean

  /** Where the header pins as the page scrolls under it.

  Defaults to sitting directly beneath the application header. A page nested inside another
  raises this by the height of the headers above it, so the two stack rather than overlap.
  */
  stickyTop?: number
}>()
</script>

<template>
  <div
    class="relative"
    :class="fill && 'flex min-h-[calc(var(--console-viewport-height)-50px)] flex-col'"
  >
    <!-- The header and the rule under it travel together, so the rule does not scroll out from
    beneath the header it belongs to. Pinned rather than fixed, so a page nested in another still
    lays its header out in flow and only pins once it reaches the one above. -->
    <div v-if="!noHeader" class="sticky z-[3] bg-default" :style="{ top: `${stickyTop}px` }">
      <div class="flex h-row items-center">
        <c-text v-if="title != null" class="ml-4" variant="title2">
          {{ title }}
        </c-text>
        <slot name="header-append" />
      </div>
      <c-separator />
    </div>
    <slot />
  </div>
</template>

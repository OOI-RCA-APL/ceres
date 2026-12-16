<script lang="ts" setup>
import type { BreadcrumbItem } from '@nuxt/ui'
import { useCssVar, usePreferredReducedMotion } from '@vueuse/core'
import { onUnmounted, watch, watchEffect } from 'vue'

import { useEngine } from '@/api/engine'
import constants from '@/constants'
import { useDrawer } from '@/drawer'
import icons from '@/icons'
import { usePageBar } from '@/page-bar'

const engine = useEngine()
const drawer = useDrawer()
const pageBar = usePageBar()

const trail = $computed((): BreadcrumbItem[] => [
  { label: engine.config.console.title ?? constants.defaultTitle, to: '/', slot: 'project' },
  ...pageBar.items,
])

const reducedMotion = usePreferredReducedMotion()

// Set by a toggle until the slide ends. The width transition applies only then, so a resize drag
// tracks the pointer and the resize grip on the edge is clipped only mid-slide.
let isSliding = $ref(false)
watch(
  () => drawer.isOpen,
  () => (isSliding = reducedMotion.value !== 'reduce'),
)

// Toasts render outside the layout, so they read how far the drawer reaches from the root to
// center on the page beside it.
const drawerInset = useCssVar('--console-drawer-inset')
watchEffect(() => {
  drawerInset.value = `${drawer.isOpen ? drawer.width : 0}px`
})
onUnmounted(() => {
  drawerInset.value = '0px'
})
</script>

<!-- The window is the scroll container, which lets the application bar pin with
`position: sticky`. A workspace page fills the screen between the bar and the footer and scrolls
its canvas and details itself. -->
<template>
  <div>
    <header
      class="border-default bg-shell text-highlighted sticky top-0 z-10 flex h-row items-center gap-2 border-b px-2"
    >
      <c-button
        aria-label="Toggle Drawer"
        color="neutral"
        :icon="icons.drawer"
        size="sm"
        variant="ghost"
        @click="drawer.toggle()"
      />
      <c-breadcrumb class="min-w-0" :items="trail" :ui="{ link: 'text-sm', list: 'flex-nowrap' }">
        <template #project-leading>
          <img alt="" class="size-5" src="/favicon.svg" />
        </template>
        <!-- The page's own crumb names the page, so it is the page's heading. -->
        <template #item-label="{ item, index }">
          <h1 v-if="index === trail.length - 1" class="truncate">{{ item.label }}</h1>
          <span v-else class="truncate">{{ item.label }}</span>
        </template>
      </c-breadcrumb>
      <div id="console-page-status" class="flex items-center" />
      <div class="flex-1" />
      <div id="console-page-actions" class="flex items-center gap-2" />
      <c-badge
        v-if="engine.config.console.label"
        class="shrink-0 font-mono"
        color="neutral"
        data-console-label
        size="sm"
        variant="outline"
      >
        {{ engine.config.console.label }}
      </c-badge>
    </header>
    <div class="flex pb-(--console-footer-height)">
      <!-- Sticky rather than fixed, so it rides the overscroll bounce with the bar and the page
      instead of holding still while they stretch. The drawer keeps its width inside while the
      frame slides, so its labels do not reflow. -->
      <div
        class="sticky top-(--spacing-row) z-10 shrink-0 self-start"
        :class="isSliding && 'overflow-hidden transition-[width] duration-150 ease-out'"
        :style="{
          height:
            'calc(var(--console-viewport-height) - var(--spacing-row) - var(--console-footer-height))',
          width: drawer.isOpen ? `${drawer.width}px` : '0px',
        }"
        @transitionend.self="isSliding = false"
      >
        <c-drawer
          v-if="drawer.isOpen || isSliding"
          class="h-full"
          :inert="!drawer.isOpen"
          :style="{ width: `${drawer.width}px` }"
        />
      </div>
      <main class="min-w-0 flex-1">
        <slot />
      </main>
    </div>
    <c-console-footer class="fixed inset-x-0 bottom-0 z-20" />
  </div>
</template>

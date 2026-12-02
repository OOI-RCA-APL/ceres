<script lang="ts" setup>
import type { BreadcrumbItem } from '@nuxt/ui'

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
    </header>
    <div class="flex pb-(--console-footer-height)">
      <!-- Sticky rather than fixed, so it rides the overscroll bounce with the bar and the page
      instead of holding still while they stretch. -->
      <c-drawer
        v-if="drawer.isOpen"
        class="sticky top-(--spacing-row) z-10 shrink-0 self-start"
        :style="{
          height:
            'calc(var(--console-viewport-height) - var(--spacing-row) - var(--console-footer-height))',
          width: `${drawer.width}px`,
        }"
      />
      <main class="min-w-0 flex-1">
        <slot />
      </main>
    </div>
    <c-console-footer class="fixed inset-x-0 bottom-0 z-20" />
  </div>
</template>

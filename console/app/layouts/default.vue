<script lang="ts" setup>
import { useDrawer } from '@/drawer'

const drawer = useDrawer()
</script>

<!-- The window is the scroll container, which lets page bars pin with `position: sticky`. A
workspace page fills the screen above the footer and scrolls its canvas and details itself. -->
<template>
  <div>
    <div class="flex pb-(--console-footer-height)">
      <!-- Sticky rather than fixed, so it rides the overscroll bounce with the page instead of
      holding still while the page stretches. -->
      <c-drawer
        v-if="drawer.isOpen"
        class="sticky top-0 z-10 shrink-0 self-start"
        :style="{
          height: 'calc(var(--console-viewport-height) - var(--console-footer-height))',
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

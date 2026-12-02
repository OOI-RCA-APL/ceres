<script lang="ts" setup>
import { useEngine } from '@/api/engine'
import { appHeaderHeight } from '@/components/c-full-page.vue'
import constants from '@/constants'
import { useDrawer } from '@/drawer'
import icons from '@/icons'
import { useNavigation } from '@/navigation'

const engine = useEngine()
const drawer = useDrawer()
const navigation = useNavigation()
</script>

<!-- The window is the scroll container, which lets page headers pin with `position: sticky`. A
workspace page fills the screen below its header and scrolls its canvas and details itself. -->
<template>
  <div>
    <header
      class="border-default bg-shell text-highlighted sticky top-0 z-10 flex items-center gap-2 border-b px-2"
      :style="{ height: `${appHeaderHeight}px` }"
    >
      <c-button
        aria-label="Toggle Drawer"
        color="neutral"
        :icon="icons.drawer"
        size="sm"
        variant="ghost"
        @click="drawer.toggle()"
      />
      <button class="flex items-center gap-2" type="button" @click="navigation.go('/')">
        <img alt="" class="size-5" src="/favicon.svg" />
        <c-text inline variant="title2">
          {{ engine.config.console.title ?? constants.defaultTitle }}
        </c-text>
      </button>
      <div class="flex-1" />
      <c-utc-clock />
    </header>
    <div class="flex">
      <!-- Sticky rather than fixed, so it rides the overscroll bounce with the header and the
      page instead of holding still while they stretch. -->
      <c-drawer
        v-if="drawer.isOpen"
        class="sticky z-10 shrink-0 self-start"
        :style="{
          top: `${appHeaderHeight}px`,
          height: `calc(var(--console-viewport-height) - ${appHeaderHeight}px)`,
          width: `${drawer.width}px`,
        }"
      />
      <main class="min-w-0 flex-1">
        <slot />
      </main>
    </div>
  </div>
</template>

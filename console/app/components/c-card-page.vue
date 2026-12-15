<script lang="ts" setup>
import type { BreadcrumbItem } from '@nuxt/ui'

const { centered = false } = defineProps<{
  title: string
  trail?: BreadcrumbItem[]
  /** A lone card in the middle of the page, for signing in and trusting a server. */
  centered?: boolean
}>()
</script>

<template>
  <c-full-page :title :trail>
    <template v-if="$slots['header-append'] != null" #header-append>
      <slot name="header-append" />
    </template>
    <!-- Centered on the page, so a wide window leaves even margins rather than one empty side. -->
    <div class="bg-page flex flex-col items-center gap-3 p-4" :class="centered && 'pt-10'">
      <c-panel
        v-if="$slots.default != null"
        class="w-full"
        :class="centered ? 'max-w-[440px]' : 'max-w-[640px]'"
      >
        <slot />
      </c-panel>
      <div v-if="$slots.sections != null" class="flex w-full max-w-[640px] flex-col gap-3">
        <slot name="sections" />
      </div>
    </div>
  </c-full-page>
</template>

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
    <div
      class="flex flex-col gap-3 bg-page p-4"
      :class="centered ? 'items-center pt-10' : 'items-start'"
    >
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

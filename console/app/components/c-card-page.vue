<script lang="ts" setup>
import type { BreadcrumbItem } from '@nuxt/ui'

defineProps<{
  title: string
  trail?: BreadcrumbItem[]
}>()
</script>

<template>
  <c-full-page :title :trail>
    <template v-if="$slots['header-append'] != null" #header-append>
      <slot name="header-append" />
    </template>
    <div class="flex flex-col items-center bg-page px-2 pt-6 pb-10">
      <div
        v-if="$slots.default != null"
        class="border-default mb-4 w-full max-w-[440px] rounded-lg border bg-card"
      >
        <slot />
      </div>
      <slot name="sections" />
    </div>
  </c-full-page>
</template>

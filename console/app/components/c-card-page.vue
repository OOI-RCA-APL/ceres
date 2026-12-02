<script lang="ts" setup>
import icons from '@/icons'
import { useNavigation } from '@/navigation'

defineProps<{
  title: string
}>()

const navigation = useNavigation()
</script>

<template>
  <c-full-page :title>
    <template #header-prepend>
      <!-- Shown only when going back stays in the app. -->
      <c-tooltip v-if="navigation.canGoBack" text="Back">
        <c-button
          aria-label="Back"
          class="-mr-2 ml-2"
          color="neutral"
          :icon="icons.arrowLeft"
          size="sm"
          variant="ghost"
          @click="navigation.back()"
        />
      </c-tooltip>
    </template>
    <template v-if="$slots['header-append'] != null" #header-append>
      <div class="mr-2 ml-auto flex items-center gap-2">
        <slot name="header-append" />
      </div>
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

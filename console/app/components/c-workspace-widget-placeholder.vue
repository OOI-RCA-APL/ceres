<script lang="ts" setup>
import type { Widget } from '@/workspace'

defineProps<{
  widget: Widget
  /** The size a lifted bare widget stood at, kept open as its room where it lands. */
  size?: { width: number; height: number } | null
}>()
</script>

<!-- Drawn where the widget in hand would land, sized and placed exactly as it would be, so the
layout on screen is the one letting go would leave behind. A lifted bare widget is drawn under the
pointer as itself, so its room is left open and faintly outlined. -->
<template>
  <div
    v-if="size != null"
    class="border-primary/50 bg-primary/5 mx-auto rounded-md border border-dashed"
    data-widget-room
    :style="{ width: `${size.width}px`, height: `${size.height}px` }"
  />
  <div
    v-else
    :class="[
      'border-primary bg-primary/10 flex h-full flex-col items-center',
      'justify-center rounded border-2 border-dashed',
    ]"
  >
    <c-text class="text-primary" variant="body1">
      {{ widget.name }}
    </c-text>
  </div>
</template>

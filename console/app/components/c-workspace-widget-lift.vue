<script lang="ts" setup>
import { watchEffect } from 'vue'

import type { WidgetLift } from '@/widget-drop'

const { lift, x, y } = defineProps<{
  lift: WidgetLift
  /** Where the pointer is, in CSS pixels from the top left of the window. */
  x: number
  y: number
}>()

let stack = $ref<HTMLElement | null>(null)

// The copies are static snapshots rather than components, so they are placed by hand. Each one
// after the first sits a step behind it, reading as a pile carried together.
watchEffect(() => {
  if (stack == null) {
    return
  }

  stack.replaceChildren(
    ...lift.copies.map((copy, index) => {
      const holder = document.createElement('div')
      holder.className = index === 0 ? 'relative' : 'absolute top-0 left-0 opacity-60'
      holder.style.zIndex = `${lift.copies.length - index}`
      if (index > 0) {
        holder.style.transform = `translate(${4 * index}px, ${4 * index}px)`
      }

      holder.append(copy)
      return holder
    }),
  )
})
</script>

<!-- The widgets in hand, drawn as themselves under the pointer at the point they were picked up
by. Out of the accessibility tree and the pointer's way, so only the real widgets answer either. -->
<template>
  <div
    aria-hidden="true"
    class="pointer-events-none fixed z-[5000] drop-shadow-lg"
    data-widget-lift
    inert
    :style="{ left: `${x - lift.grab.x}px`, top: `${y - lift.grab.y}px` }"
  >
    <div ref="stack" class="relative" />
  </div>
</template>

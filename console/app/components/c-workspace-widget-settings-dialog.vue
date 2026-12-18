<script lang="ts" setup>
import type { Component } from 'vue'

import type { Widget } from '@/workspace'

const { widget, targets, component } = defineProps<{
  widget: Widget

  /** The widgets the dialog edits together, this one among them, when more than one. */
  targets: Widget[] | null

  /** The kind's settings component. */
  component: Component
}>()

const open = defineModel<boolean>('open', { required: true })
</script>

<template>
  <c-modal v-model:open="open">
    <template #content>
      <!-- Held to the viewport with the body scrolling inside it, so a long settings form stays
      reachable and "Done" stays on screen rather than below the fold. -->
      <div class="flex max-h-[85vh] flex-col">
        <div class="min-h-0 flex-1 overflow-y-auto">
          <c-workspace-widget-batch-settings
            v-if="targets != null && targets.length > 1"
            :component
            :widgets="targets"
          />
          <component :is="component as any" v-else :widget />
        </div>
        <c-separator />
        <c-button block color="primary" label="Done" variant="ghost" @click="open = false" />
      </div>
    </template>
  </c-modal>
</template>

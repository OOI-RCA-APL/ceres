<script lang="ts" setup>
import type { Component } from 'vue'

import type { Widget } from '@/workspace'
import { provideWidgetBatch } from '@/workspace/widget-batch'

const { widgets, component } = defineProps<{
  /** Widgets of one kind, edited together. */
  widgets: Widget[]

  /** The kind's settings component, which edits the batch's draft as if it were one widget. */
  component: Component
}>()

const batch = provideWidgetBatch(widgets)
</script>

<template>
  <component :is="component as any" :widget="batch.draft" />
</template>

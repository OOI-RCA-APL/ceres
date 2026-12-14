<script lang="ts" setup>
import { type MetricsWidget, useMixedFields } from '@/workspace'

const { widget } = defineProps<{
  widget: MetricsWidget
}>()

// Fields several edited widgets disagree on show as mixed.
const isMixed = useMixedFields()

const shown = [
  { value: 'cpu', label: 'Engine CPU' },
  { value: 'memory', label: 'Engine Memory' },
  { value: 'disks', label: 'Engine Disks' },
  { value: 'database', label: 'Engine Database' },
  { value: 'records', label: 'Component Records' },
  { value: 'activity', label: 'Component Activity' },
]

const perComponent = $computed(() => widget.shows === 'records' || widget.shows === 'activity')
</script>

<template>
  <c-workspace-widget-settings :widget>
    <c-schema-form-value
      v-model="widget.shows"
      :mixed="isMixed('shows')"
      :schema="{
        type: 'string',
        title: 'Shows',
        description: 'The figures the widget shows, over the page statistics span.',
        enum: shown.map((option) => option.value),
        enumLabels: shown.map((option) => option.label),
      }"
    />
    <c-workspace-address-select
      v-if="perComponent"
      :model-value="widget.address ?? null"
      root-label="All Components"
      @update:model-value="(value) => (widget.address = value)"
    />
    <c-schema-form-value
      v-if="!perComponent"
      v-model="widget.view"
      :mixed="isMixed('view')"
      :schema="{
        type: 'string',
        title: 'Opens On',
        description: 'Whether the widget opens on its table or its chart.',
        enum: ['table', 'chart'],
        enumLabels: ['Table', 'Chart'],
      }"
    />
  </c-workspace-widget-settings>
</template>

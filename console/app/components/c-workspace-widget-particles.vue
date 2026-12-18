<script lang="ts" setup>
import { toTitle } from '@/utilities'
import type { ParticlesWidget } from '@/workspace'

const { widget } = defineProps<{
  widget: ParticlesWidget
}>()

const columns = $computed(() => [
  { label: 'Connection', name: 'connection', minWidth: 80 },
  { label: 'Type', name: 'type', minWidth: 52 },
  ...widget.dataColumns.map((path) => ({
    label: toTitle(path.replace(/^data\./, '')),
    name: path,
    minWidth: 52,
  })),
  { label: 'Data', name: 'data' },
])
</script>

<template>
  <c-record-view :columns="columns" :widget />
</template>

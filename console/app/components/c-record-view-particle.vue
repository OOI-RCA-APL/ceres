<script lang="ts" setup>
import { get } from 'lodash-es'

import type { Particle } from '@/api/particles'
import { highlight } from '@/utilities'

const { particle, dataColumns = [] } = defineProps<{
  particle: Particle
  /** Data fields shown as columns of their own, by path such as `data.depth`. */
  dataColumns?: readonly string[]
}>()

const renderedData = $computed(() => highlight(JSON.stringify(particle.data), 'json'))

/** A data field's value as its column shows it, text as written and anything else as JSON. A
record without the field shows nothing. */
function columnValue(path: string): string {
  const value: unknown = get(particle, path)
  if (value === undefined) {
    return ''
  }

  return typeof value === 'string' ? value : JSON.stringify(value)
}
</script>

<template>
  <c-record-view-record :record="particle">
    <c-record-view-connection :address="particle.address" :name="particle.connection" />
    <c-record-view-cell
      class="w-0 min-w-13"
      :filter="{ field: 'type', value: particle.type }"
      name="type"
    >
      <span class="font-mono text-3xs">
        {{ particle.type }}
      </span>
    </c-record-view-cell>
    <c-record-view-cell
      v-for="path in dataColumns"
      :key="path"
      class="w-0 min-w-13"
      :filter="{ field: path, value: get(particle, path) }"
      :name="path"
    >
      <span class="font-mono text-3xs whitespace-nowrap">{{ columnValue(path) }}</span>
    </c-record-view-cell>
    <c-record-view-cell name="data">
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div class="font-mono text-3xs whitespace-nowrap" v-html="renderedData" />
    </c-record-view-cell>
  </c-record-view-record>
</template>

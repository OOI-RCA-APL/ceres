<script lang="ts" setup>
import { chartAxisIndexes, chartAxisName, chartUnitGroups } from '@/chart-entries'
import type { DataEntry, ParticleDataSource } from '@/data-sources'
import { useDerivedParticleUnit } from '@/particle-types'
import { useWorkspace } from '@/workspace'
import type { ChartAxis } from '@/workspace'

const { entries, index } = defineProps<{
  /** The chart's entries, which decide the unit this axis plots. */
  entries: DataEntry[]
  /** The axis edited, `0` for the left and `1` for the right. */
  index: 0 | 1
}>()

/** The live working copy of the axis, whose fields the form writes in place. */
const axis = $(defineModel<ChartAxis>({ required: true }))

const workspace = useWorkspace()

const group = $computed(() => chartUnitGroups(entries)[index])

const particleSources = $computed(() => {
  const indexes = chartAxisIndexes(entries)
  return entries.flatMap((entry): ParticleDataSource[] =>
    entry.source.kind === 'particle' && indexes.get(entry.id) === index ? [entry.source] : [],
  )
})

const derived = $(useDerivedParticleUnit(() => particleSources, workspace).unit)

// Offered as the unit input's placeholder so a blank setting says what the axis will show.
const defaultName = $computed(() => chartAxisName(group, derived))
</script>

<template>
  <div class="flex flex-col gap-1">
    <c-text variant="title3">{{ index === 0 ? 'Left Axis' : 'Right Axis' }}</c-text>
    <div class="grid grid-cols-2 gap-x-2">
      <c-schema-form-value
        v-model="axis.unit"
        :schema="{
          type: 'string',
          title: 'Unit',
          optional: true,
          default: defaultName || undefined,
        }"
      />
      <c-schema-form-value
        v-model="axis.decimals"
        :schema="{ type: 'integer', title: 'Decimals', minimum: 0, maximum: 10, default: 2 }"
      />
    </div>
    <div class="grid grid-cols-2 gap-x-2">
      <c-schema-form-value
        v-model="axis.fromZero"
        align="center"
        :schema="{ type: 'boolean', title: 'From Zero' }"
        :show-type="false"
      />
      <c-schema-form-value
        v-model="axis.flipY"
        align="center"
        :schema="{ type: 'boolean', title: 'Flip Axis' }"
        :show-type="false"
      />
    </div>
  </div>
</template>

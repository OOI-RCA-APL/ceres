<script lang="ts" setup>
import { chartAccepts, chartUnitGroups } from '@/chart-entries'
import type { ParticleManualEntry } from '@/components/c-particle-manual-entry.vue'
import type { DataSource } from '@/data-sources'
import { particleEntry } from '@/particle-series'
import { useDeclaredUnits } from '@/particle-types'
import { storedFields, storedRange, type TimeRange } from '@/time-range'
import { ChartWidgetFitModel, useMixedFields, useWorkspace } from '@/workspace'
import type { ChartWidget } from '@/workspace'

const { widget } = defineProps<{
  widget: ChartWidget
}>()

// Fields several edited widgets disagree on show as mixed.
const isMixed = useMixedFields()

const storedDefault = $computed<TimeRange>({
  get: () => storedRange(widget.after, widget.timespan),
  set: (range) => {
    const { after, timespan } = storedFields(range)
    widget.after = after
    widget.timespan = timespan
  },
})

function addEntry(entry: ParticleManualEntry) {
  widget.entries = [...widget.entries, particleEntry(entry, entry.label ?? null)]
}

const workspace = useWorkspace()
const declared = $(useDeclaredUnits(() => widget.entries, workspace).declared)

const hasSecondAxis = $computed(() => chartUnitGroups(widget.entries, declared).length > 1)

/** Why the chart cannot take `source`, its axes being full with other units. */
function chartRefusal(source: DataSource): string | null {
  return chartAccepts(widget.entries, [source])
    ? null
    : 'A chart plots at most two units, one per axis.'
}
</script>

<template>
  <c-workspace-widget-settings :widget>
    <!-- The chart itself, so every change below shows as it is made. -->
    <div class="border-default mb-4 h-48 overflow-hidden rounded-md border p-2">
      <c-workspace-widget-chart preview :widget="widget" />
    </div>
    <c-text class="mb-2" variant="title2">Data</c-text>
    <c-data-picker
      v-model:entries="widget.entries"
      :accepts="chartRefusal"
      class="mb-2"
      collapse-unselected
      :focus-search="widget.entries.length === 0"
    />
    <c-particle-manual-entry class="mb-2" labeled @choose="addEntry" />
    <c-data-entry-list class="mb-4" :widget />
    <c-text class="mb-2" variant="title2">Range</c-text>
    <!-- The range the chart opens with, which each viewer then moves on the chart itself. -->
    <c-time-range v-model="storedDefault" class="mb-4" />
    <c-text class="mb-2" variant="title2">Display</c-text>
    <c-schema-form-value
      v-model="widget.fit"
      class="mb-2"
      :mixed="isMixed('fit')"
      :schema="{
        type: 'string',
        title: 'Fit To (Y Axis)',
        enum: ChartWidgetFitModel.options,
      }"
    />
    <c-chart-axis-settings v-model="widget.axis" :entries="widget.entries" :index="0" />
    <c-chart-axis-settings
      v-if="hasSecondAxis"
      v-model="widget.secondAxis"
      class="mt-2"
      :entries="widget.entries"
      :index="1"
    />
  </c-workspace-widget-settings>
</template>

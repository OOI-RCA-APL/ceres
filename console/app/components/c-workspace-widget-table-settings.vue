<script lang="ts" setup>
import type { ParticleManualEntry } from '@/components/c-particle-manual-entry.vue'
import type { DataEntry } from '@/data-sources'
import { tableStatisticNames } from '@/data-table'
import { particleEntry } from '@/particle-series'
import { TableWidgetStatisticModel, useMixedFields } from '@/workspace'
import type { TableWidget, TableWidgetStatistic } from '@/workspace'

const { widget } = defineProps<{
  widget: TableWidget
}>()

// Fields several edited widgets disagree on show as mixed.
const isMixed = useMixedFields()

function addEntry(entry: ParticleManualEntry) {
  widget.entries = [...widget.entries, particleEntry(entry, entry.label ?? null)]
}

/** Show or hide `statistic`, keeping the columns in their one order. */
function setStatistic(statistic: TableWidgetStatistic, shown: boolean) {
  const kept = new Set(widget.statistics)
  if (shown) {
    kept.add(statistic)
  } else {
    kept.delete(statistic)
  }

  widget.statistics = TableWidgetStatisticModel.options.filter((option) => kept.has(option))
}

const thresholdKeys = [
  { key: 'warningBelow', title: 'Warning Below' },
  { key: 'warningAbove', title: 'Warning Above' },
  { key: 'errorBelow', title: 'Error Below' },
  { key: 'errorAbove', title: 'Error Above' },
] as const

type ThresholdKey = (typeof thresholdKeys)[number]['key']

function thresholdOf(entry: DataEntry, key: ThresholdKey): number | null {
  return widget.thresholds[entry.id]?.[key] ?? null
}

function setThreshold(entry: DataEntry, key: ThresholdKey, value: number | null | undefined) {
  widget.thresholds = {
    ...widget.thresholds,
    [entry.id]: { ...widget.thresholds[entry.id], [key]: value ?? null },
  }
}
</script>

<template>
  <c-workspace-widget-settings :widget>
    <!-- The table itself, so every change below shows as it is made. -->
    <div class="border-default mb-4 max-h-48 overflow-auto rounded-md border">
      <c-workspace-widget-table preview :widget="widget" />
    </div>
    <c-text class="mb-2" variant="title2">Data</c-text>
    <c-data-picker
      v-model:entries="widget.entries"
      class="mb-2"
      collapse-unselected
      :focus-search="widget.entries.length === 0"
    />
    <c-particle-manual-entry class="mb-2" labeled @choose="addEntry" />
    <c-data-entry-list class="mb-4" :widget>
      <template #entry="{ entry }">
        <!-- Each row's bounds, since one bound cannot fit rows of different units. -->
        <div class="grid grid-cols-2 gap-2 px-2 pb-1" data-entry-thresholds>
          <c-schema-form-value
            v-for="threshold in thresholdKeys"
            :key="threshold.key"
            :model-value="thresholdOf(entry, threshold.key)"
            :schema="{ type: 'number', title: threshold.title, optional: true }"
            @update:model-value="setThreshold(entry, threshold.key, $event as number | null)"
          />
        </div>
      </template>
    </c-data-entry-list>
    <c-text class="mb-2" variant="title2">Columns</c-text>
    <div class="mb-2 flex flex-wrap gap-4">
      <c-checkbox
        v-for="statistic in TableWidgetStatisticModel.options"
        :key="statistic"
        :label="tableStatisticNames[statistic]"
        :model-value="widget.statistics.includes(statistic)"
        @update:model-value="setStatistic(statistic, $event === true)"
      />
    </div>
    <div class="mb-4 grid grid-cols-2 gap-2">
      <div class="flex flex-col gap-1">
        <c-text variant="th">Statistics Span</c-text>
        <c-statistics-span-select v-model="widget.span" />
      </div>
      <c-schema-form-value
        v-model="widget.over"
        :mixed="isMixed('over')"
        :schema="{
          type: 'string',
          format: 'duration',
          title: 'Now Over',
          description: 'The trailing window a total reads over, such as 1h or 30d.',
          default: '1h',
        }"
      />
      <c-schema-form-value
        v-model="widget.decimals"
        :mixed="isMixed('decimals')"
        :schema="{
          type: 'integer',
          title: 'Decimals',
          minimum: 0,
          maximum: 10,
          default: 2,
        }"
      />
    </div>
  </c-workspace-widget-settings>
</template>

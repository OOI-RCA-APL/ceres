<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'

import { useEngine } from '@/api/engine'
import { defaultSeriesColor } from '@/chart'
import { chartSeriesType } from '@/chart-entries'
import { dataSourceName } from '@/data-sources'
import type { DataEntry } from '@/data-sources'
import icons from '@/icons'
import { duplicateEntry } from '@/particle-series'
import { connectionLabel, useParticleTypesByAddress } from '@/particle-types'
import { ChartWidgetSeriesTypeModel } from '@/workspace'
import type { ChartWidget, ChartWidgetSeriesType, TableWidget } from '@/workspace'

/** The live working copy whose entries this lists, each with its label and color, and its shape
on a chart. */
const { widget } = defineProps<{ widget: ChartWidget | TableWidget }>()

defineSlots<{
  /** More settings of one entry, shown under its row. */
  entry?: (props: { entry: DataEntry }) => unknown
}>()

const chart = $computed(() => (widget.type === 'chart' ? widget : null))

const engine = useEngine()

const declaredByAddress = $(
  useParticleTypesByAddress(() =>
    widget.entries.flatMap((entry) =>
      entry.source.kind === 'particle' ? (entry.source.address?.toString() ?? []) : [],
    ),
  ).types,
)

/** Where a particle entry reads from, in the established path notation. */
function particlePath(entry: DataEntry): string | null {
  if (entry.source.kind !== 'particle') {
    return null
  }

  const address = entry.source.address?.toString() ?? '(no address)'
  return `${address}::particles::${entry.source.type ?? '(no type)'}`
}

/** The connection a particle entry is narrowed to, for its badge. */
function connectionBadge(entry: DataEntry): string | null {
  const { source } = entry
  if (source.kind !== 'particle') {
    return null
  }

  switch (source.connection.kind) {
    case 'all':
      return null
    case 'unattributed':
      return 'No Connection'
    case 'named':
      return source.address == null
        ? source.connection.name
        : connectionLabel(engine, source.address.toString(), source.connection.name)
  }
}

/** Why a particle entry names something the components do not declare, if it does.

A driver rename leaves the entry behind pointing at a type nothing produces, and the chart then
draws an empty plot with nothing on screen saying why.
*/
function entryWarning(entry: DataEntry): string | null {
  const { source } = entry
  // Nothing is known before the component list lands, which is not the same as nothing existing.
  if (source.kind !== 'particle' || engine.components.all.length === 0) {
    return null
  }

  const address = source.address?.toString() ?? ''
  const declared = declaredByAddress.get(address)
  if (declared == null || engine.components.get(address) == null) {
    return `No component at ${address}.`
  }

  if (!declared.some((current) => current.type === source.type)) {
    return `${address} declares no particle type "${source.type}".`
  }

  return null
}

function entryItems(entry: DataEntry): DropdownMenuItem[] {
  return [
    {
      label: 'Duplicate',
      icon: icons.duplicate,
      onSelect: () => (widget.entries = duplicateEntry(widget.entries, entry.id)),
    },
  ]
}

// What the view draws this entry in. An entry without a chosen color has none to show, and the
// swatch must still stand for the series or row it edits.
function colorOf(entry: DataEntry, index: number): string {
  return entry.color ?? defaultSeriesColor(index)
}

function setType(entry: DataEntry, type: ChartWidgetSeriesType) {
  if (chart != null) {
    chart.seriesTypes = { ...chart.seriesTypes, [entry.id]: type }
  }
}

/** Remove `entry` with the settings the widget keeps for it by ID. */
function remove(entry: DataEntry) {
  widget.entries = widget.entries.filter((current) => current.id !== entry.id)
  if (widget.type === 'chart') {
    const { [entry.id]: _removed, ...rest } = widget.seriesTypes
    widget.seriesTypes = rest
  } else {
    const { [entry.id]: _removed, ...rest } = widget.thresholds
    widget.thresholds = rest
  }
}
</script>

<template>
  <div class="border-default rounded-md border py-1">
    <div v-if="widget.entries.length === 0" class="px-2 py-1">
      <c-text variant="description">No data chosen.</c-text>
    </div>
    <div v-for="(entry, index) in widget.entries" :key="entry.id" data-entry>
      <div class="flex min-h-6 items-center gap-2 px-2 py-0.5">
        <div class="flex min-w-0 grow flex-col">
          <div class="flex items-center gap-1.5">
            <span class="truncate font-mono text-2xs">{{ dataSourceName(entry.source) }}</span>
            <c-badge
              v-if="connectionBadge(entry) != null"
              color="neutral"
              :label="connectionBadge(entry) ?? ''"
              size="sm"
              variant="subtle"
            />
            <c-tooltip v-if="entryWarning(entry) != null" :text="entryWarning(entry) ?? ''">
              <c-icon class="text-warning shrink-0" :name="icons.warning" size="14" />
            </c-tooltip>
          </div>
          <c-text v-if="particlePath(entry) != null" class="truncate" variant="mono-xs">
            {{ particlePath(entry) }}
          </c-text>
        </div>
        <input
          v-model="entry.label"
          :class="[
            'border-default focus:border-primary w-40 shrink-0 rounded-sm border',
            'bg-transparent px-1.5 py-0.5 text-xs outline-none',
          ]"
          placeholder="Label"
          spellcheck="false"
          type="text"
        />
        <c-tooltip v-if="chart != null" text="Series Type">
          <c-select
            class="w-24 shrink-0"
            :items="[...ChartWidgetSeriesTypeModel.options]"
            :model-value="chartSeriesType(chart, entry)"
            size="xs"
            variant="ghost"
            @update:model-value="(value: ChartWidgetSeriesType) => setType(entry, value)"
          />
        </c-tooltip>
        <c-tooltip :text="chart == null ? 'Row Color' : 'Series Color'">
          <c-color-input
            :model-value="colorOf(entry, index)"
            @update:model-value="entry.color = $event"
          />
        </c-tooltip>
        <c-dropdown-menu :items="entryItems(entry)" size="sm">
          <c-button
            aria-label="More"
            color="neutral"
            :icon="icons.more"
            size="xs"
            square
            variant="ghost"
          />
        </c-dropdown-menu>
        <c-button
          aria-label="Remove"
          color="neutral"
          :icon="icons.cancel"
          size="xs"
          square
          variant="ghost"
          @click="remove(entry)"
        />
      </div>
      <!-- Records count by the family's standard filter, a payload prefix included. -->
      <c-filter-bar
        v-if="entry.source.kind === 'records'"
        v-model="entry.source.query"
        class="px-2 pb-1"
        :record-kind="entry.source.family"
      />
      <slot :entry name="entry" />
    </div>
  </div>
</template>

<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import { useEngine } from '@/api/engine'
import { defaultSeriesColor } from '@/chart'
import { formatDataValue } from '@/data-format'
import { dataSourceName, dataUnitGroup } from '@/data-sources'
import { type DataTableRow, tableStatisticNames, useDataTable } from '@/data-table'
import icons from '@/icons'
import { connectionLabel } from '@/particle-types'
import { statisticsSpans } from '@/statistics-span'
import { displayDuration, parseDuration } from '@/time'
import { type TableWidget, useWorkspace } from '@/workspace'

const { widget, preview = false } = defineProps<{
  widget: TableWidget
  /** Drawn in its own settings, where a row's history would open over the settings. */
  preview?: boolean
}>()

const emit = defineEmits<{
  /** The empty table's "Choose Data" asks for the settings that choose it. */
  settingsRequested: []
}>()

const engine = useEngine()
const workspace = useWorkspace()

/** The trailing window a total's "Now" covers, an hour where the setting is unreadable. */
const over = $computed(() => {
  try {
    return parseDuration(widget.over).asMilliseconds()
  } catch {
    return parseDuration('1h').asMilliseconds()
  }
})

const { rows, isLoading } = useDataTable({
  entries: () => widget.entries,
  statistics: () => widget.statistics,
  span: () => widget.span,
  over: () => over,
  resolveAddress: workspace.resolveAddress,
  resolveFilter: workspace.resolveFilterAddress,
  resolveComponent: workspace.resolveComponentAddress,
})

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

const columns = $computed((): TableColumn<DataTableRow>[] => [
  { id: 'source', header: 'Source' },
  { id: 'now', header: 'Now', meta: figure },
  ...widget.statistics.map((statistic) => ({
    id: statistic,
    header: tableStatisticNames[statistic],
    meta: figure,
  })),
])

/** The row's name: its entry's label or source's, and the connection a split row stands for. */
function rowName(row: DataTableRow): string {
  const name = row.entry.label ?? dataSourceName(row.entry.source)
  if (row.split == null) {
    return name
  }

  const { connection } = row.split
  if (connection == null) {
    return `${name} (No Connection)`
  }

  const address =
    row.source.kind === 'particle' ? workspace.resolveAddress(row.source.address) : null
  const label =
    address == null ? connection : connectionLabel(engine, address.toString(), connection)
  return `${name} (${label})`
}

function rowColor(row: DataTableRow): string {
  return row.entry.color ?? defaultSeriesColor(widget.entries.indexOf(row.entry))
}

function statisticText(row: DataTableRow, statistic: TableWidget['statistics'][number]): string {
  const value = row.statistics[statistic]
  return value == null ? '' : formatDataValue(value, dataUnitGroup(row.source), widget.decimals)
}

/** What the columns cover, so a reader knows which window each number is from. */
const caption = $computed(() => {
  const window = displayDuration(over / 1000, { decimals: 0, hideOne: true })
  const now = `"Now" totals cover the last ${window}.`
  return widget.statistics.length === 0
    ? now
    : `${now} Statistics cover the ${statisticsSpans[widget.span].label.toLowerCase()}.`
})
</script>

<template>
  <div
    v-if="widget.entries.length === 0"
    class="flex min-h-full flex-1 items-center justify-center"
  >
    <c-tooltip text="Choose Data">
      <c-button
        aria-label="Choose Data"
        class="rounded-full"
        color="primary"
        :icon="icons.add"
        @click="emit('settingsRequested')"
      />
    </c-tooltip>
  </div>
  <div v-else class="relative flex h-full flex-col overflow-auto">
    <c-loading-indicator :loading="isLoading" />
    <c-table
      :columns
      :data="rows"
      :get-row-id="(row: DataTableRow) => row.key"
      :ui="{ tr: 'group' }"
    >
      <template #source-cell="{ row }">
        <span class="flex items-center gap-2" data-table-source>
          <span
            class="size-2 shrink-0 rounded-full"
            :style="{ background: rowColor(row.original) }"
          />
          <span class="truncate">{{ rowName(row.original) }}</span>
          <!-- Shown on the row's hover or keyboard focus, and while its history is open, since a
          column of chart icons would crowd the names. -->
          <span
            v-if="!preview"
            class="opacity-0 group-hover:opacity-100 focus-within:opacity-100 has-data-[state=open]:opacity-100"
          >
            <c-data-table-history
              :name="rowName(row.original)"
              :row="row.original"
              :table="widget"
            />
          </span>
        </span>
      </template>
      <template #now-cell="{ row }">
        <c-data-table-now
          :decimals="widget.decimals"
          :over
          :row="row.original"
          :thresholds="widget.thresholds[row.original.entry.id]"
        />
      </template>
      <template
        v-for="statistic in widget.statistics"
        :key="statistic"
        #[`${statistic}-cell`]="{ row }"
      >
        <c-tooltip
          v-if="row.original.missing[statistic] != null"
          :text="row.original.missing[statistic]"
        >
          <c-text class="text-muted" element="span" variant="body3">Not Available</c-text>
        </c-tooltip>
        <template v-else>{{ statisticText(row.original, statistic) }}</template>
      </template>
    </c-table>
    <c-text class="px-3 py-1" variant="description">{{ caption }}</c-text>
  </div>
</template>

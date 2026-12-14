<script lang="ts" setup>
import { dataCapabilities, dataEntry, dataSourceName } from '@/data-sources'
import type { DataTableRow } from '@/data-table'
import icons from '@/icons'
import { useNotify } from '@/notify'
import { type ChartWidget, createWidget, type TableWidget, useWorkspace } from '@/workspace'

const { name, row, table } = defineProps<{
  row: DataTableRow
  /** The row's name as the table shows it. */
  name: string
  table: TableWidget
}>()

const emit = defineEmits<{ close: [] }>()

const notify = useNotify()
const workspace = useWorkspace()

/** Why the row has no history to chart, or `null` when it has one. */
const refusal = $computed(() => {
  if (row.now != null && !row.now.available) {
    return 'Nothing measures this here, so it has no history.'
  }

  if (row.source.kind === 'particle' && row.source.field == null) {
    return 'A record holds several values. Choose one field to chart it.'
  }

  return null
})

/** A chart of the row's source alone, in the row's color. */
function rowChart(): ChartWidget {
  const widget = createWidget('chart') as ChartWidget
  widget.name = name
  widget.entries = [{ ...dataEntry(row.source), color: row.entry.color ?? null }]
  return widget
}

/** The chart drawn here, built once when the panel opens so the rows refreshing under it never
replace it and restart its loading. */
const chart = rowChart()

const unit = $computed(() => dataCapabilities(row.source).unit)

/** Add the chart in a row of its own under the table, wherever the table stands when asked. */
function addChart() {
  const position = workspace.positionOf(table.id)
  if (position == null) {
    notify.error('The table is no longer on the workspace, so no chart was added.')
    emit('close')
    return
  }

  const added = rowChart()
  workspace.insertWidgetsAt([added], {
    layout: position.layout,
    row: position.row + 1,
    column: null,
  })
  workspace.selectWidgets([added.id])
  emit('close')
}
</script>

<template>
  <div class="flex w-[min(32rem,calc(100vw-2rem))] flex-col gap-2 p-3" data-row-history>
    <div class="flex items-center gap-2">
      <c-text class="grow truncate" variant="title3">{{ name }}</c-text>
      <c-button
        v-if="refusal == null && workspace.canEdit"
        color="neutral"
        :icon="icons.chart"
        label="Add Chart"
        size="xs"
        variant="outline"
        @click="addChart"
      />
    </div>
    <c-text v-if="refusal != null" variant="body3">{{ refusal }}</c-text>
    <template v-else>
      <!-- The chart's own range bar sets the range, pages it and says how old its data is. -->
      <div class="h-56">
        <c-workspace-widget-chart preview :widget="chart" />
      </div>
      <c-text variant="description">
        {{ dataSourceName(row.source) }}{{ unit == null ? '' : `, in ${unit}` }}
      </c-text>
    </template>
  </div>
</template>

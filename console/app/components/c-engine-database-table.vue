<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import type { EngineMetrics } from '@/api/engine-metrics'
import { formatByteSize, formatNumber } from '@/utilities'

const { metrics } = defineProps<{ metrics: EngineMetrics | null }>()

const emit = defineEmits<{ pick: [series: (name: string) => boolean] }>()

/** A kind of record and the table holding it, in the order the counts chart stacks them. */
type DatabaseKind = { name: string; table: string; series: (name: string) => boolean }

const kinds: DatabaseKind[] = [
  { name: 'Messages', table: 'messages', series: (name) => name === 'Messages' },
  { name: 'Particles', table: 'particles', series: (name) => name === 'Particles' },
  { name: 'Alerts', table: 'alerts', series: (name) => name === 'Alerts' },
  // The chart splits log entries by level, so the kind takes every level's series.
  { name: 'Logs', table: 'logs', series: (name) => name.endsWith(' Logs') },
]

type DatabaseRow = {
  name: string
  bytes: number | null
  rows: number | null
  kind: DatabaseKind | null
  total?: true
}

/** One row per kind, the remaining tables summed as "Other", and the whole database last.

PostgreSQL alone reports table sizes, so on SQLite only the total has a size.
*/
const rows = $computed((): DatabaseRow[] => {
  const tables = metrics?.tables ?? []
  if (metrics == null) {
    return []
  }

  const known = new Set(kinds.map((kind) => kind.table))
  const other = tables.filter((table) => !known.has(table.name))
  const sized = tables.length > 0
  return [
    ...kinds.map((kind) => {
      const table = tables.find((candidate) => candidate.name === kind.table)
      return { name: kind.name, bytes: table?.bytes ?? null, rows: table?.rows ?? null, kind }
    }),
    {
      name: 'Other',
      bytes: sized ? other.reduce((sum, table) => sum + table.bytes, 0) : null,
      rows: null,
      kind: null,
    },
    { name: 'Total', bytes: metrics.database_size, rows: null, kind: null, total: true },
  ]
})

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

/** Whether the database reports each table, which PostgreSQL does and SQLite does not. */
const isSized = $computed(() => (metrics?.tables.length ?? 0) > 0)

const columns = $computed((): TableColumn<DatabaseRow>[] => [
  { id: 'name', header: 'Records' },
  ...(isSized ? [{ id: 'rows', header: 'Rows', meta: figure }] : []),
  { id: 'bytes', header: 'Size', meta: figure },
])
</script>

<template>
  <c-table
    :columns
    :data="rows"
    :meta="{ class: { tr: (row) => (row.original.total ? 'font-medium' : '') } }"
  >
    <template #name-cell="{ row }">
      <c-tooltip v-if="row.original.kind != null" :text="`Chart ${row.original.name} Alone`">
        <button
          class="hover:text-primary cursor-pointer"
          type="button"
          @click="emit('pick', row.original.kind.series)"
        >
          {{ row.original.name }}
        </button>
      </c-tooltip>
      <span v-else>{{ row.original.name }}</span>
    </template>
    <template #rows-cell="{ row }">
      {{ row.original.rows == null ? '' : `~${formatNumber(row.original.rows, 0)}` }}
    </template>
    <template #bytes-cell="{ row }">
      <span v-if="row.original.bytes != null">{{ formatByteSize(row.original.bytes) }}</span>
      <span v-else class="text-dimmed">Not reported</span>
    </template>
  </c-table>
</template>

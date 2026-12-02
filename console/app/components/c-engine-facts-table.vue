<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import type { EngineSnapshot } from '@/api/engine-metrics'
import { displayDuration, useTime, utc } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

const { snapshot } = defineProps<{ snapshot: EngineSnapshot | null }>()

const time = useTime()

type EngineFact = { name: string; value: string; error?: boolean }

/** The engine's own state as rows, with the write backlog only while it holds records. */
const facts = $computed((): EngineFact[] => {
  if (snapshot == null) {
    return []
  }

  const started = snapshot.started == null ? null : utc(snapshot.started)
  const rows: EngineFact[] = [
    { name: 'Ceres', value: snapshot.version },
    { name: 'Python', value: snapshot.python },
    {
      name: 'Started',
      value: started == null ? 'Starting' : `${started.format('YYYY-MM-DD HH:mm:ss')} UTC`,
    },
    {
      name: 'Uptime',
      value: started == null ? '' : displayDuration(time.now.diff(started) / 1000),
    },
  ]
  const backlog = snapshot.backlog
  if (backlog != null && backlog.records > 0) {
    const held = [
      `${formatNumber(backlog.records, 0)} records`,
      `${formatByteSize(backlog.memory_bytes)} in memory`,
      `${formatByteSize(backlog.spool_bytes)} spooled`,
    ]
    rows.push({ name: 'Write Backlog', value: held.join(', ') })
    const dropped = Object.entries(backlog.dropped)
    if (dropped.length > 0) {
      rows.push({
        name: 'Dropped',
        value: dropped.map(([name, count]) => `${formatNumber(count, 0)} ${name}`).join(', '),
        error: true,
      })
    }
  }

  return rows
})

const columns: TableColumn<EngineFact>[] = [
  { accessorKey: 'name', header: 'Property', meta: { class: { td: 'text-muted w-0' } } },
  { accessorKey: 'value', header: 'Value' },
]
</script>

<template>
  <c-table :columns :data="facts" :ui="{ thead: 'hidden' }">
    <template #value-cell="{ row }">
      <span :class="row.original.error && 'text-error'">{{ row.original.value }}</span>
    </template>
  </c-table>
</template>

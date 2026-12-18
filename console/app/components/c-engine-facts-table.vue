<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import type { EngineSnapshot } from '@/api/engine-metrics'
import { displayDuration, useTime, utc } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

const { snapshot } = defineProps<{ snapshot: EngineSnapshot | null }>()

const time = useTime()

type EngineFact = { name: string; value: string; tone?: 'warning' | 'error' }

/** The engine's own state as rows, with dropped records only once the backlog dropped some. */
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
  if (backlog == null || backlog.records === 0) {
    rows.push({ name: 'Write Backlog', value: 'None' })
  } else {
    const held = [
      `${formatNumber(backlog.records, 0)} records`,
      `${formatByteSize(backlog.memory_bytes)} in memory`,
      `${formatByteSize(backlog.spool_bytes)} spooled`,
    ]
    rows.push({ name: 'Write Backlog', value: held.join(', '), tone: 'warning' })
  }

  const dropped = Object.entries(backlog?.dropped ?? {})
  if (dropped.length > 0) {
    rows.push({
      name: 'Dropped',
      value: dropped.map(([name, count]) => `${formatNumber(count, 0)} ${name}`).join(', '),
      tone: 'error',
    })
  }

  return rows
})

// Written out so the Tailwind scanner sees each class.
const toneText = { warning: 'text-warning', error: 'text-error' }

const columns: TableColumn<EngineFact>[] = [
  { accessorKey: 'name', header: 'Property', meta: { class: { td: 'text-muted w-0' } } },
  { accessorKey: 'value', header: 'Value' },
]
</script>

<template>
  <c-table :columns :data="facts" :ui="{ thead: 'hidden' }">
    <template #value-cell="{ row }">
      <span :class="row.original.tone != null && toneText[row.original.tone]">{{
        row.original.value
      }}</span>
    </template>
  </c-table>
</template>

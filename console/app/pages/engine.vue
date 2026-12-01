<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { EngineDisk } from '@/api/engine-metrics'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { displayDuration, duration, useTime, utc } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

definePageMeta({ auth: 'admin' })

const engine = useEngine()
const dialogs = useDialogs()
const time = useTime()

const refetchInterval = duration(5, 's').asMilliseconds()

const snapshotQuery = useQuery({
  queryKey: ['engine'],
  queryFn: () => engine.snapshot(),
  refetchInterval,
})

const metricsQuery = useQuery({
  queryKey: ['engine-metrics'],
  queryFn: () => engine.metrics(utc().subtract(duration(1, 'd')).format()),
  refetchInterval,
})

const snapshot = $computed(() => snapshotQuery.data.value ?? null)
const metrics = $computed(() => snapshot?.metrics ?? null)
const history = $computed(() => metricsQuery.data.value ?? null)
const backlog = $computed(() => snapshot?.backlog ?? null)

type EngineFact = { name: string; value: string; error?: boolean }

/** The engine's own state as rows, with the write backlog only while it holds records. */
const facts = $computed((): EngineFact[] => {
  if (snapshot == null) {
    return []
  }

  const started = snapshot.started == null ? null : utc(snapshot.started)
  const rows: EngineFact[] = [
    { name: 'Version', value: snapshot.version },
    {
      name: 'Started',
      value: started == null ? 'Starting' : `${started.format('YYYY-MM-DD HH:mm:ss')} UTC`,
    },
    {
      name: 'Uptime',
      value: started == null ? '' : displayDuration(time.now.diff(started) / 1000),
    },
  ]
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

const factColumns: TableColumn<EngineFact>[] = [
  { accessorKey: 'name', header: 'Property', meta: { class: { td: 'text-muted w-0' } } },
  { accessorKey: 'value', header: 'Value' },
]

function percent(disk: EngineDisk) {
  return disk.total <= 0 ? 0 : (100 * disk.used) / disk.total
}

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

const diskColumns: TableColumn<EngineDisk>[] = [
  { id: 'mount', header: 'Mount' },
  { id: 'used', header: 'Used', meta: figure },
  { id: 'total', header: 'Total', meta: figure },
  { id: 'share', header: 'Full', meta: { class: { td: 'w-1/3' } } },
]

const databaseCard = $ref<{ showChart: () => void } | null>(null)
const countsChart = $ref<{ show: (shown: (name: string) => boolean) => void } | null>(null)

function chartKind(series: (name: string) => boolean) {
  databaseCard?.showChart()
  countsChart?.show(series)
}
</script>

<template>
  <c-full-page title="Engine">
    <template #header-append>
      <div class="flex-1" />
      <c-button
        class="mr-2"
        :icon="icons.configuration"
        size="xs"
        variant="ghost"
        @click="dialogs.reload()"
      >
        Reload Configuration
      </c-button>
    </template>

    <div class="grid grid-cols-12 items-start gap-4 p-4">
      <c-engine-usage-card class="col-span-12 lg:col-span-6" :history resource="cpu" title="CPU" />
      <c-engine-usage-card
        class="col-span-12 lg:col-span-6"
        :history
        resource="memory"
        title="Memory"
      />

      <c-engine-card ref="databaseCard" class="col-span-12 lg:col-span-7" title="Database">
        <template #table>
          <c-engine-database-table :metrics @pick="chartKind" />
        </template>
        <template #chart>
          <c-record-counts-chart ref="countsChart" />
        </template>
      </c-engine-card>

      <div class="col-span-12 flex flex-col gap-4 lg:col-span-5">
        <section class="border-default overflow-hidden rounded-md border">
          <div class="flex h-10 items-center px-3">
            <c-text element="h2" variant="title3">Engine</c-text>
          </div>
          <c-table :columns="factColumns" :data="facts" :ui="{ thead: 'hidden' }">
            <template #value-cell="{ row }">
              <span :class="row.original.error && 'text-error'">{{ row.original.value }}</span>
            </template>
          </c-table>
        </section>

        <section class="border-default overflow-hidden rounded-md border">
          <div class="flex h-10 items-center px-3">
            <c-text element="h2" variant="title3">Disks</c-text>
          </div>
          <c-table :columns="diskColumns" :data="metrics?.disks ?? []">
            <template #mount-cell="{ row }">
              <c-text variant="mono-sm">{{ row.original.mount_point }}</c-text>
            </template>
            <template #used-cell="{ row }">{{ formatByteSize(row.original.used) }}</template>
            <template #total-cell="{ row }">{{ formatByteSize(row.original.total) }}</template>
            <template #share-cell="{ row }">
              <c-progress
                :color="percent(row.original) >= 90 ? 'error' : 'primary'"
                :model-value="percent(row.original)"
                size="sm"
              />
            </template>
          </c-table>
        </section>
      </div>
    </div>
  </c-full-page>
</template>

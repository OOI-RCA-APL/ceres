<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'
import { computed } from 'vue'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { EngineDisk } from '@/api/engine-metrics'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { usePreferences } from '@/preferences'
import { statisticsSpanStart } from '@/statistics-span'
import { duration } from '@/time'
import { formatByteSize } from '@/utilities'

definePageMeta({ auth: 'admin' })

const engine = useEngine()
const dialogs = useDialogs()
const preferences = usePreferences()

const refetchInterval = duration(5, 's').asMilliseconds()

const snapshotQuery = useQuery({
  queryKey: ['engine'],
  queryFn: () => engine.snapshot(),
  refetchInterval,
})

const metricsQuery = useQuery({
  queryKey: computed(() => ['engine-metrics', preferences.statisticsSpan]),
  queryFn: () => engine.metrics(statisticsSpanStart(preferences.statisticsSpan)),
  refetchInterval,
  placeholderData: (previous) => previous,
})

const snapshot = $computed(() => snapshotQuery.data.value ?? null)
const metrics = $computed(() => snapshot?.metrics ?? null)
const history = $computed(() => metricsQuery.data.value ?? null)

function percent(disk: EngineDisk) {
  return disk.total <= 0 ? 0 : (100 * disk.used) / disk.total
}

// A disk this full or fuller warns, and one nearly out of room is an error.
const diskWarning = 85
const diskError = 95

function diskColor(disk: EngineDisk) {
  const share = percent(disk)
  return share >= diskError ? 'error' : share >= diskWarning ? 'warning' : 'primary'
}

// Written out so the Tailwind scanner sees each class.
const diskText = { error: 'text-error', warning: 'text-warning', primary: '' }

const figure = { class: { th: 'text-right', td: 'text-right tabular-nums' } }

const diskColumns: TableColumn<EngineDisk>[] = [
  { id: 'mount', header: 'Mount' },
  { id: 'used', header: 'Used', meta: figure },
  { id: 'total', header: 'Total', meta: figure },
  { id: 'share', header: 'Full', meta: { class: { td: 'w-1/3' } } },
]

const databaseCard = $ref<{ showChart: () => void } | null>(null)
const recordChart = $ref<{ show: (shown: string) => Promise<void> } | null>(null)

async function chartKind(series: string) {
  databaseCard?.showChart()
  await recordChart?.show(series)
}
</script>

<template>
  <c-full-page title="Engine">
    <div class="grid grid-cols-12 items-start gap-4 p-4">
      <!-- What the page shows and acts on, ahead of the figures it governs. -->
      <div
        class="border-default bg-card col-span-12 flex h-10 items-center gap-2 rounded-md border px-3"
      >
        <c-text element="span" variant="body2">Statistics Over</c-text>
        <c-statistics-span-select />
        <div class="grow" />
        <c-button
          color="neutral"
          :icon="icons.configuration"
          size="xs"
          variant="ghost"
          @click="dialogs.reload()"
        >
          Reload Configuration
        </c-button>
      </div>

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
          <c-record-chart ref="recordChart" :metrics />
        </template>
      </c-engine-card>

      <div class="col-span-12 flex flex-col gap-4 lg:col-span-5">
        <c-section-card title="Engine">
          <c-engine-facts-table :snapshot />
        </c-section-card>

        <c-engine-card title="Disks">
          <template #table>
            <c-table :columns="diskColumns" :data="metrics?.disks ?? []">
              <template #mount-cell="{ row }">
                <c-text variant="mono-md">{{ row.original.mount_point }}</c-text>
              </template>
              <template #used-cell="{ row }">{{ formatByteSize(row.original.used) }}</template>
              <template #total-cell="{ row }">{{ formatByteSize(row.original.total) }}</template>
              <template #share-cell="{ row }">
                <div class="flex items-center gap-2">
                  <c-progress
                    class="grow"
                    :color="diskColor(row.original)"
                    :model-value="percent(row.original)"
                    size="sm"
                  />
                  <span
                    class="w-9 text-right tabular-nums"
                    :class="diskText[diskColor(row.original)]"
                  >
                    {{ percent(row.original).toFixed(0) }}%
                  </span>
                </div>
              </template>
            </c-table>
          </template>
          <template #chart>
            <c-engine-disks-chart :history />
          </template>
        </c-engine-card>
      </div>
    </div>
  </c-full-page>
</template>

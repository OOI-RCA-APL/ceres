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
      <c-statistics-span-select class="mr-2" />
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
        <c-section-card title="Engine">
          <c-engine-facts-table :snapshot />
        </c-section-card>

        <c-section-card title="Disks">
          <c-table :columns="diskColumns" :data="metrics?.disks ?? []">
            <template #mount-cell="{ row }">
              <c-text variant="mono-md">{{ row.original.mount_point }}</c-text>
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
        </c-section-card>
      </div>
    </div>
  </c-full-page>
</template>

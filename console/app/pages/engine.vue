<script lang="ts" setup>
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { duration, utc } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

definePageMeta({ auth: 'admin' })

const engine = useEngine()
const dialogs = useDialogs()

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

const started = $computed(() =>
  snapshot?.started == null ? 'Starting' : utc(snapshot.started).format('YYYY-MM-DD HH:mm:ss'),
)

const dropped = $computed(() =>
  Object.entries(backlog?.dropped ?? {})
    .map(([name, count]) => `${name} ${count}`)
    .join(', '),
)

function percent(part: number, whole: number) {
  return whole <= 0 ? 0 : (100 * part) / whole
}
</script>

<template>
  <c-full-page title="Engine">
    <template #header-append>
      <c-text v-if="snapshot" class="text-muted ml-3" variant="body2">
        Version {{ snapshot.version }}, started {{ started }} UTC
      </c-text>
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

    <div class="grid grid-cols-12 gap-4 p-4">
      <section class="border-default col-span-12 rounded-md border lg:col-span-6">
        <c-text class="px-3 pt-2" element="h2" variant="title3">CPU</c-text>
        <c-engine-usage-table :history resource="cpu" />
        <c-engine-metrics-chart :history resource="cpu" />
      </section>
      <section class="border-default col-span-12 rounded-md border lg:col-span-6">
        <c-text class="px-3 pt-2" element="h2" variant="title3">Memory</c-text>
        <c-engine-usage-table :history resource="memory" />
        <c-engine-metrics-chart :history resource="memory" />
      </section>

      <section
        class="border-default col-span-12 flex flex-col gap-3 rounded-md border p-3 lg:col-span-6"
      >
        <c-text element="h2" variant="title3">Disks</c-text>
        <div
          v-for="disk in metrics?.disks ?? []"
          :key="disk.mount_point"
          class="flex flex-col gap-1"
        >
          <div class="flex items-baseline gap-2">
            <c-text class="min-w-0 flex-1 truncate" variant="mono-md">
              {{ disk.mount_point }}
            </c-text>
            <c-text class="text-muted" variant="body2">
              {{ formatByteSize(disk.used) }} of {{ formatByteSize(disk.total) }}
            </c-text>
          </div>
          <c-progress
            :color="percent(disk.used, disk.total) >= 90 ? 'error' : 'primary'"
            :model-value="percent(disk.used, disk.total)"
            size="sm"
          />
        </div>
      </section>

      <section
        class="border-default col-span-12 flex flex-col gap-2 rounded-md border p-3 lg:col-span-6"
      >
        <c-text element="h2" variant="title3">Database</c-text>
        <c-text variant="body2">Size: {{ formatByteSize(metrics?.database_size ?? null) }}</c-text>
        <table v-if="(metrics?.tables.length ?? 0) > 0" class="w-full">
          <tbody>
            <tr v-for="table in metrics?.tables ?? []" :key="table.name">
              <td>
                <c-text variant="mono-md">{{ table.name }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ formatByteSize(table.bytes) }}</c-text>
              </td>
              <td class="text-muted text-right">
                <c-text variant="body2">
                  {{ table.rows == null ? '' : `~${formatNumber(table.rows, 0)} rows` }}
                </c-text>
              </td>
            </tr>
          </tbody>
        </table>
        <template v-if="backlog != null && backlog.records > 0">
          <c-text class="mt-2" element="h3" variant="title3">Write Backlog</c-text>
          <c-text variant="body2">Records: {{ backlog.records }}</c-text>
          <c-text variant="body2">Memory: {{ formatByteSize(backlog.memory_bytes) }}</c-text>
          <c-text variant="body2">Spool: {{ formatByteSize(backlog.spool_bytes) }}</c-text>
          <c-text v-if="dropped" class="text-error" variant="body2">Dropped: {{ dropped }}</c-text>
        </template>
      </section>

      <section class="border-default col-span-12 rounded-md border">
        <c-text class="px-3 pt-2" element="h2" variant="title3">Records</c-text>
        <c-record-counts-chart />
      </section>
    </div>
  </c-full-page>
</template>

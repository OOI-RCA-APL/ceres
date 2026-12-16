<script lang="ts" setup>
import { Address } from '@/api/address'
import { useEngine } from '@/api/engine'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import { useDialogs } from '@/dialogs'
import { useEngineFigures } from '@/engine-figures'
import { engineDatabaseWidgets, engineDisksWidgets } from '@/engine-widgets'
import icons from '@/icons'
import { usePersisted } from '@/persistence'

definePageMeta({ auth: true })

const engine = useEngine()
const dialogs = useDialogs()
const figures = useEngineFigures()

const engineAddress = Address.parse('@')

const persisted = usePersisted({
  schema: ({ object, boolean }) =>
    object({
      jobs: boolean().default(true),
      exporters: boolean().default(true),
    }),
  methods: [{ type: 'local-storage' as const, key: ['engine-page'] }],
})

const snapshot = $computed(() => figures.snapshot.value)
const metrics = $computed(() => figures.metrics.value)
const history = $computed(() => figures.history.value)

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
          v-if="engine.auth.isAdmin"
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

      <c-engine-card
        ref="databaseCard"
        class="col-span-12 lg:col-span-7"
        title="Database"
        :widgets="engineDatabaseWidgets"
      >
        <template #table>
          <c-engine-database-table :metrics @pick="chartKind" />
        </template>
        <template #chart>
          <c-record-chart ref="recordChart" :metrics />
        </template>
      </c-engine-card>

      <div class="col-span-12 flex flex-col gap-4 lg:col-span-5">
        <c-panel title="Engine">
          <c-engine-facts-table :snapshot />
        </c-panel>

        <c-engine-card
          title="Disks"
          :widgets="(view: TableChartView) => engineDisksWidgets(metrics, view)"
        >
          <template #table>
            <c-engine-disks-table :metrics />
          </template>
          <template #chart>
            <c-engine-disks-chart :history />
          </template>
        </c-engine-card>

        <!-- Pruners, exporters and jobs declared at the top of `ceres.yaml`, for the whole
        engine rather than one component. -->
        <c-panel divided title="Maintenance">
          <c-list flush>
            <c-component-jobs-section v-model:expanded="persisted.jobs" :address="engineAddress" />
            <c-component-exporters-section
              v-model:expanded="persisted.exporters"
              :address="engineAddress"
            />
          </c-list>
        </c-panel>
      </div>
    </div>
  </c-full-page>
</template>

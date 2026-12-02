<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import { Address, engineRoot } from '@/api/address'
import type { Alert } from '@/api/alerts'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { Level } from '@/api/shared'
import type { StatusFigure } from '@/components/c-status-figures.vue'
import icons from '@/icons'
import { levelColor, levelSeverity } from '@/levels'
import { usePreferences } from '@/preferences'
import { displayDuration, duration, utc } from '@/time'

const engine = useEngine()
const preferences = usePreferences()

type ComponentStatusColor = 'neutral' | 'success' | 'warning' | 'error'

/** A component's state in one word, and whether it needs attention. */
function statusOf(address: Address): { label: string; color: ComponentStatusColor } {
  const status = engine.statuses.get(address)
  if (status == null) {
    return { label: 'Unknown', color: 'neutral' }
  }

  if (!status.running) {
    // An enabled component is meant to run, so one that is not is a failure rather than a choice.
    return status.enabled === true
      ? { label: 'Stopped', color: 'error' }
      : { label: status.enabled === false ? 'Disabled' : 'Stopped', color: 'neutral' }
  }

  switch (status.connectivity) {
    case 'disconnected':
      return { label: 'Disconnected', color: 'warning' }
    case 'connecting':
      return { label: 'Connecting', color: 'warning' }
    default:
      return { label: 'Running', color: 'success' }
  }
}

function connectionsOf(address: Address) {
  const connections = engine.statuses.get(address)?.connections ?? []
  const connected = connections.filter((connection) => connection.connectivity === 'connected')
  return { connected: connected.length, total: connections.length }
}

const statusText = {
  neutral: 'text-muted',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
}

// The server rolls alert counts up to each top-level component, so the whole deployment is those
// plus what the engine root reported itself.
const alertLevels = $computed(() => {
  const counts = new Map<Level, number>()
  const subjects = [
    ...engine.components.topLevel.map((component) => component.address),
    Address.parse(engineRoot),
  ]

  for (const subject of subjects) {
    const statistics = engine.statistics.get(subject)
    for (const entry of statistics?.alerts.levels ?? []) {
      counts.set(entry.level, (counts.get(entry.level) ?? 0) + entry.count)
    }
  }

  return [...counts.entries()].sort(([a], [b]) => levelSeverity[b] - levelSeverity[a])
})

const figures = $computed((): StatusFigure[] => {
  const statuses = engine.components.all.map((component) => statusOf(component.address))
  const running = statuses.filter((status) => status.color !== 'neutral').length
  const failed = statuses.filter((status) => status.color === 'error').length

  const connections = engine.components.all.map((component) => connectionsOf(component.address))
  const connected = connections.reduce((sum, count) => sum + count.connected, 0)
  const total = connections.reduce((sum, count) => sum + count.total, 0)

  const alertCount = alertLevels.reduce((sum, [, count]) => sum + count, 0)
  const worst = alertLevels[0]?.[0] ?? null
  const window = displayDuration(preferences.statisticsDuration, { hideOne: true })

  return [
    {
      label: 'Running',
      value: `${running} of ${statuses.length}`,
      detail: failed > 0 ? `${failed} stopped while enabled` : undefined,
      color: failed > 0 ? 'error' : 'neutral',
    },
    {
      label: 'Connections',
      value: total === 0 ? 'None' : `${connected} of ${total}`,
      detail: connected < total ? `${total - connected} not connected` : undefined,
      color: connected < total ? 'warning' : 'neutral',
    },
    {
      label: 'Alerts',
      value: String(alertCount),
      detail:
        alertCount === 0
          ? `None in the last ${window}`
          : `${alertLevels.map(([level, count]) => `${count} ${level}`).join(', ')}, last ${window}`,
      color: worst == null ? 'neutral' : figureColor(worst),
    },
  ]
})

function figureColor(level: Level): ComponentStatusColor {
  const color = levelColor(level)
  return color === 'info' ? 'neutral' : color
}

let search = $ref('')

const listed = $computed(() => {
  const text = search.trim().toLowerCase()
  return engine.components.all.filter((component) =>
    component.address.toString().toLowerCase().includes(text),
  )
})

type ListedComponent = (typeof engine.components.all)[number]

const componentColumns: TableColumn<ListedComponent>[] = [
  { id: 'address', header: 'Component' },
  { id: 'status', header: 'Status' },
  {
    id: 'connections',
    header: 'Connections',
    meta: { class: { th: 'text-right', td: 'text-right tabular-nums' } },
  },
  { id: 'alerts', header: 'Alerts', meta: { class: { th: 'text-right', td: 'text-right' } } },
]

const alertsQuery = useQuery({
  queryKey: ['recent-alerts'],
  queryFn: () => engine.alerts.getAll({ limit: 10, order: 'timestamp:desc' }),
  refetchInterval: duration(15, 's').asMilliseconds(),
})

const recentAlerts = $computed(() => alertsQuery.data.value ?? [])

const alertColumns: TableColumn<Alert>[] = [
  { id: 'time', header: 'Time (UTC)' },
  { id: 'component', header: 'Component' },
  { id: 'level', header: 'Level' },
  { id: 'type', header: 'Type' },
]

function componentLink(address: Address) {
  return address.toString() === engineRoot ? '/engine' : `/components/${address}`
}
</script>

<template>
  <c-full-page title="Components">
    <div class="flex flex-col gap-4 p-4">
      <c-status-figures :figures />

      <c-section-card title="Components">
        <template #actions>
          <c-input
            v-model="search"
            aria-label="Search Components"
            :icon="icons.search"
            placeholder="Search"
            size="xs"
          />
        </template>
        <c-table :columns="componentColumns" :data="listed" empty="No components match.">
          <template #address-cell="{ row }">
            <nuxt-link class="hover:text-primary" :to="componentLink(row.original.address)">
              {{ row.original.address }}
            </nuxt-link>
          </template>
          <template #status-cell="{ row }">
            <span :class="statusText[statusOf(row.original.address).color]">
              {{ statusOf(row.original.address).label }}
            </span>
          </template>
          <template #connections-cell="{ row }">
            <template v-if="connectionsOf(row.original.address).total > 0">
              {{ connectionsOf(row.original.address).connected }} of
              {{ connectionsOf(row.original.address).total }}
            </template>
          </template>
          <template #alerts-cell="{ row }">
            <c-alerts-indicator :address="row.original.address" />
          </template>
        </c-table>
      </c-section-card>

      <c-section-card title="Recent Alerts">
        <c-table :columns="alertColumns" :data="recentAlerts" empty="No alerts yet.">
          <template #time-cell="{ row }">
            <span class="tabular-nums">
              {{ utc(row.original.timestamp).format('YYYY-MM-DD HH:mm:ss') }}
            </span>
          </template>
          <template #component-cell="{ row }">
            <nuxt-link class="hover:text-primary" :to="componentLink(row.original.address)">
              {{ row.original.address }}
            </nuxt-link>
          </template>
          <template #level-cell="{ row }">
            <c-badge :color="levelColor(row.original.level)" size="sm" variant="subtle">
              {{ row.original.level }}
            </c-badge>
          </template>
          <template #type-cell="{ row }">
            <c-text variant="mono-md">{{ row.original.type }}</c-text>
          </template>
        </c-table>
      </c-section-card>
    </div>
  </c-full-page>
</template>

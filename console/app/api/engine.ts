import { defineStore } from 'pinia'

import { useAccess } from '@/api/access'
import type { AddressSelector } from '@/api/address'
import { useAlerts } from '@/api/alerts'
import { useAuth } from '@/api/auth'
import { useClient } from '@/api/client'
import { useComponents } from '@/api/components'
import { useConfig } from '@/api/config'
import {
  type EngineMetricsHistory,
  EngineMetricsHistoryModel,
  type EngineSnapshot,
  EngineSnapshotModel,
} from '@/api/engine-metrics'
import { useFiles } from '@/api/files'
import { useGroups } from '@/api/groups'
import { useLogs } from '@/api/logs'
import { useMessages } from '@/api/messages'
import { useParticles } from '@/api/particles'
import { usePermissions } from '@/api/permissions'
import { type ReloadPlan, ReloadPlanModel, type ReloadRequest } from '@/api/reload'
import { useStatistics } from '@/api/statistics'
import { useStatuses } from '@/api/statuses'
import { useUsers } from '@/api/users'
import { useWorkspaces } from '@/workspace'

export type Engine = ReturnType<typeof useEngine>

export const useEngine = defineStore('engine', () => {
  const client = useClient()

  const auth = useAuth()
  const components = useComponents()
  const config = useConfig()
  const files = useFiles()
  const groups = useGroups()
  const messages = useMessages()
  const particles = useParticles()
  const access = useAccess()
  const permissions = usePermissions()
  const alerts = useAlerts()
  const logs = useLogs()
  const statistics = useStatistics()
  const statuses = useStatuses()
  const users = useUsers()
  const workspaces = useWorkspaces()

  async function start(address: AddressSelector) {
    return await client.post('/api/start', {
      data: { address },
    })
  }

  async function stop(address: AddressSelector) {
    return await client.post('/api/stop', {
      data: { address },
    })
  }

  async function enable(address: AddressSelector) {
    return await client.post('/api/enable', {
      data: { address },
    })
  }

  async function disable(address: AddressSelector) {
    return await client.post('/api/disable', {
      data: { address },
    })
  }

  async function up(address: AddressSelector) {
    return await client.post('/api/up', {
      data: { address },
    })
  }

  async function down(address: AddressSelector) {
    return await client.post('/api/down', {
      data: { address },
    })
  }

  /** Plan a reload of the configuration file, or apply one. An applied reload that names the
  `fingerprint` of a dry run refuses a file changed since, with `reload-config-changed-error`.
  */
  async function reload(request: ReloadRequest): Promise<ReloadPlan> {
    const plan = await client.post('/api/reload', { data: request, parse: ReloadPlanModel })
    if (plan.applied) {
      await auth.refresh()
      await components.refetch()
    }

    return plan
  }

  /** The engine's current state: version, start time, newest metrics and write backlog. */
  async function snapshot(): Promise<EngineSnapshot> {
    return await client.get('/api/engine', { parse: EngineSnapshotModel })
  }

  /** The engine's metrics from `after` on, each measurement of the last hour and one stored
  summary per period before it. */
  async function metrics(after?: string): Promise<EngineMetricsHistory> {
    return await client.get('/api/engine/metrics', {
      query: after == null ? {} : { after },
      parse: EngineMetricsHistoryModel,
    })
  }

  return {
    access,
    alerts,
    auth,
    components,
    config,
    files,
    groups,
    logs,
    messages,
    particles,
    permissions,
    statistics,
    statuses,
    users,
    workspaces,
    start,
    stop,
    enable,
    disable,
    up,
    down,
    reload,
    snapshot,
    metrics,
  }
})

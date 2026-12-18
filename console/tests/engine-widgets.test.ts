import { describe, expect, it } from 'vitest'

import type { EngineMetrics, EngineMetricsHistory } from '@/api/engine-metrics'
import { dataSourceName } from '@/data-sources'
import {
  engineDatabaseWidgets,
  engineDisksSources,
  engineUsageSources,
  engineUsageWidgets,
} from '@/engine-widgets'

/** One live measurement with no database server, as on SQLite. */
const history: EngineMetricsHistory = {
  stored: [],
  live: [
    {
      timestamp: '2026-12-01T20:01:00Z',
      process: { cpu: 1, memory: 1 },
      system: { cpu: 1, memory: 1 },
      memory_total: 8,
      database_size: 0,
      database_server: null,
      disks: [],
      tables: [],
    },
  ],
}

describe("an Engine page card's workspace copy", () => {
  it('reads the users the card lists, in its order, and none it leaves out', () => {
    expect(engineUsageSources(history, 'cpu').map(dataSourceName)).toEqual([
      'Engine CPU',
      'System CPU',
    ])
    expect(engineUsageSources(history, 'memory').map(dataSourceName)).toEqual([
      'Engine Memory',
      'System Memory',
    ])
  })

  it('takes the view the card shows, named after the card', () => {
    const [table] = engineUsageWidgets('CPU', history, 'cpu', 'table')
    const [chart] = engineUsageWidgets('CPU', history, 'cpu', 'chart')

    expect(table).toMatchObject({ type: 'table', name: 'CPU', statistics: ['average', 'maximum'] })
    expect(chart).toMatchObject({ type: 'chart', name: 'CPU' })
    expect(engineUsageWidgets('CPU', null, 'cpu', 'table')).toEqual([])
  })

  it('names each disk by its mount, so the copy follows the disks the engine reports', () => {
    const metrics = { disks: [{ mount_point: '/' }, { mount_point: '/data' }] } as EngineMetrics

    expect(engineDisksSources(metrics).map(dataSourceName)).toEqual([
      'Disk Used (/)',
      'Disk Used (/data)',
    ])
    expect(engineDisksSources(null)).toEqual([])
  })

  it("counts each kind of record, the table adding the database's size", () => {
    const [table] = engineDatabaseWidgets('table')
    const [chart] = engineDatabaseWidgets('chart')
    const shown = (widget: typeof table) =>
      widget?.type === 'table' || widget?.type === 'chart'
        ? widget.entries.map((entry) => dataSourceName(entry.source))
        : []

    expect(shown(chart)).toEqual(['Messages', 'Particles', 'Alerts', 'Log Entries'])
    expect(shown(table)).toEqual([
      'Messages',
      'Particles',
      'Alerts',
      'Log Entries',
      'Database Size',
    ])
  })
})

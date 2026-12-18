import { describe, expect, it } from 'vitest'

import type { EngineMetrics, EngineMetricsSummary } from '@/api/engine-metrics'
import { engineUsageSums } from '@/engine-usage'

const spread = (average: number, maximum: number) => ({ average, maximum })

function minute(measurements: number, cpu: number, maximum: number): EngineMetricsSummary {
  return {
    timestamp: '2026-12-01T20:00:00Z',
    measurements,
    process_cpu: spread(cpu, maximum),
    process_memory: spread(1, 1),
    system_cpu: spread(cpu, maximum),
    system_memory: spread(1, 1),
    database_cpu: null,
    database_memory: null,
    memory_total: 8,
    database_size: 0,
    disks: [],
  }
}

function live(cpu: number): EngineMetrics {
  return {
    timestamp: '2026-12-01T20:01:00Z',
    process: { cpu, memory: 1 },
    system: { cpu, memory: 1 },
    memory_total: 8,
    database_size: 0,
    database_server: null,
    disks: [],
    tables: [],
  }
}

describe('engineUsageSums', () => {
  it('weighs stored minutes by their measurements and takes the latest live value as now', () => {
    const [engine] = engineUsageSums(
      { stored: [minute(3, 10, 40), minute(1, 50, 60)], live: [live(20), live(30)] },
      'cpu',
    )

    expect(engine).toMatchObject({ now: 30, peak: 60 })
    expect(engine?.average).toBeCloseTo((3 * 10 + 50 + 20 + 30) / 6)
  })

  it('leaves out a user with no figures', () => {
    const names = engineUsageSums({ stored: [minute(1, 1, 1)], live: [] }, 'cpu').map(
      (sums) => sums.user.name,
    )

    expect(names).toEqual(['Engine', 'System'])
  })
})

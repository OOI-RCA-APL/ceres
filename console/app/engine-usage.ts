import type {
  EngineMetrics,
  EngineMetricsHistory,
  EngineMetricsSummary,
  EngineSpread,
  EngineUsage,
} from '@/api/engine-metrics'
import type { EngineDataMetric } from '@/data-sources'

/** What a usage figure measures. */
export type EngineResource = 'cpu' | 'memory'

/** One user of the host's CPU and memory, as the Engine page charts and tabulates it. */
export type EngineUser = {
  name: string

  /** Fixed rather than by position, so a user keeps its color when another has no data. */
  series: number
  /** The data source metric reading this user's use of each resource, which a copy of the card on
  a workspace shows. */
  metrics: Record<EngineResource, EngineDataMetric>
  live: (metrics: EngineMetrics) => EngineUsage | null
  stored: (summary: EngineMetricsSummary, resource: EngineResource) => EngineSpread | null
}

export const engineUsers: EngineUser[] = [
  {
    name: 'Engine',
    series: 0,
    metrics: { cpu: 'process-cpu', memory: 'process-memory' },
    live: (metrics) => metrics.process,
    stored: (summary, resource) =>
      resource === 'cpu' ? summary.process_cpu : summary.process_memory,
  },
  {
    name: 'Database Server',
    series: 1,
    metrics: { cpu: 'database-cpu', memory: 'database-memory' },
    live: (metrics) => metrics.database_server,
    stored: (summary, resource) =>
      resource === 'cpu' ? summary.database_cpu : summary.database_memory,
  },
  {
    name: 'System',
    series: 2,
    metrics: { cpu: 'system-cpu', memory: 'system-memory' },
    live: (metrics) => metrics.system,
    stored: (summary, resource) =>
      resource === 'cpu' ? summary.system_cpu : summary.system_memory,
  },
]

/** One user's figures for one resource over the loaded history. */
export type EngineUsageSums = {
  user: EngineUser
  now: number | null
  average: number | null
  peak: number | null
}

/** Each user's latest, average and peak use of `resource` across `history`.

The average weighs each stored minute by its measurements and each live measurement as one, so a
partly sampled minute counts for what it holds. Users with no figures at all are left out.
*/
export function engineUsageSums(
  history: EngineMetricsHistory | null,
  resource: EngineResource,
): EngineUsageSums[] {
  const pick = (usage: EngineUsage) => (resource === 'cpu' ? usage.cpu : usage.memory)

  return engineUsers
    .map((user) => {
      let total = 0
      let count = 0
      let peak: number | null = null
      for (const summary of history?.stored ?? []) {
        const spread = user.stored(summary, resource)
        if (spread != null) {
          total += spread.average * summary.measurements
          count += summary.measurements
          peak = Math.max(peak ?? spread.maximum, spread.maximum)
        }
      }

      let now: number | null = null
      for (const metrics of history?.live ?? []) {
        const usage = user.live(metrics)
        if (usage != null) {
          now = pick(usage)
          total += now
          count += 1
          peak = Math.max(peak ?? now, now)
        }
      }

      return { user, now, average: count === 0 ? null : total / count, peak }
    })
    .filter((sums) => sums.peak != null)
}

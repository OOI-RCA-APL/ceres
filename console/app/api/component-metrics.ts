import * as z from 'zod'

/** What a component runs. */
export type ComponentRunKind = z.infer<typeof ComponentRunKindModel>
export const ComponentRunKindModel = z.enum(['routine', 'job', 'procedure'])

/** The runs of one routine, job or procedure that ended within a span. */
export type ComponentRuns = z.infer<typeof ComponentRunsModel>
export const ComponentRunsModel = z.object({
  kind: ComponentRunKindModel,
  name: z.string(),
  count: z.number(),
  failures: z.number(),
  /** The runs' durations together, in seconds. */
  seconds: z.number(),
  /** The longest run, in seconds. */
  longest: z.number(),
})

/** What one connection received within a span. */
export type ComponentConnectionMetrics = z.infer<typeof ComponentConnectionMetricsModel>
export const ComponentConnectionMetricsModel = z.object({
  name: z.string(),
  bytes: z.number(),
  messages: z.number(),
  reconnects: z.number(),
  last_received: z.string().nullable(),
})

/** What a component's connections received and what it ran within a span starting at
`timestamp`. */
export type ComponentMetricsReading = z.infer<typeof ComponentMetricsReadingModel>
export const ComponentMetricsReadingModel = z.object({
  timestamp: z.string(),
  connections: z.array(ComponentConnectionMetricsModel),
  runs: z.array(ComponentRunsModel),
})

/** One reading per measurement of the last hour, and one per stored period before it, each left
out when the component did nothing in it. */
export type ComponentMetricsHistory = z.infer<typeof ComponentMetricsHistoryModel>
export const ComponentMetricsHistoryModel = z.object({
  live: z.array(ComponentMetricsReadingModel),
  stored: z.array(ComponentMetricsReadingModel),
})

/** Every reading's counts added up per connection and per run, in first-seen order. */
export function sumComponentMetrics(history: ComponentMetricsHistory): {
  connections: ComponentConnectionMetrics[]
  runs: ComponentRuns[]
} {
  const connections = new Map<string, ComponentConnectionMetrics>()
  const runs = new Map<string, ComponentRuns>()
  for (const reading of [...history.stored, ...history.live]) {
    for (const connection of reading.connections) {
      const sum = connections.get(connection.name)
      if (sum == null) {
        connections.set(connection.name, { ...connection })
        continue
      }

      sum.bytes += connection.bytes
      sum.messages += connection.messages
      sum.reconnects += connection.reconnects
      sum.last_received = latest(sum.last_received, connection.last_received)
    }

    for (const run of reading.runs) {
      const key = `${run.kind}:${run.name}`
      const sum = runs.get(key)
      if (sum == null) {
        runs.set(key, { ...run })
        continue
      }

      sum.count += run.count
      sum.failures += run.failures
      sum.seconds += run.seconds
      sum.longest = Math.max(sum.longest, run.longest)
    }
  }

  return { connections: [...connections.values()], runs: [...runs.values()] }
}

// ISO 8601 UTC timestamps of one format order the same as text.
function latest(first: string | null, second: string | null): string | null {
  if (first == null || second == null) {
    return first ?? second
  }

  return first > second ? first : second
}

import * as z from 'zod'

/** The CPU and memory a process or a whole machine uses, CPU in percent of every core. */
export type EngineUsage = z.infer<typeof EngineUsageModel>
export const EngineUsageModel = z.object({
  cpu: z.number(),
  memory: z.number(),
})

export type EngineDisk = z.infer<typeof EngineDiskModel>
export const EngineDiskModel = z.object({
  mount_point: z.string(),
  used: z.number(),
  total: z.number(),
})

export type EngineTable = z.infer<typeof EngineTableModel>
export const EngineTableModel = z.object({
  name: z.string(),
  bytes: z.number(),
  /** The planner's estimate, `null` before the table was first analyzed. */
  rows: z.number().nullable(),
})

/** One measurement of every resource the engine uses. */
export type EngineMetrics = z.infer<typeof EngineMetricsModel>
export const EngineMetricsModel = z.object({
  timestamp: z.string(),
  process: EngineUsageModel,
  system: EngineUsageModel,
  memory_total: z.number(),
  database_size: z.number(),
  database_server: EngineUsageModel.nullable(),
  disks: z.array(EngineDiskModel),
  /** Each table's size, on PostgreSQL only. */
  tables: z.array(EngineTableModel).default([]),
})

export type EngineSpread = z.infer<typeof EngineSpreadModel>
export const EngineSpreadModel = z.object({
  average: z.number(),
  maximum: z.number(),
})

/** The metrics of one stored period, starting at `timestamp`. */
export type EngineMetricsSummary = z.infer<typeof EngineMetricsSummaryModel>
export const EngineMetricsSummaryModel = z.object({
  timestamp: z.string(),
  measurements: z.number(),
  process_cpu: EngineSpreadModel,
  process_memory: EngineSpreadModel,
  system_cpu: EngineSpreadModel,
  system_memory: EngineSpreadModel,
  database_cpu: EngineSpreadModel.nullable(),
  database_memory: EngineSpreadModel.nullable(),
  memory_total: z.number(),
  database_size: z.number(),
  disks: z.array(EngineDiskModel),
})

/** Each measurement of the last hour, and one stored summary per period before it. */
export type EngineMetricsHistory = z.infer<typeof EngineMetricsHistoryModel>
export const EngineMetricsHistoryModel = z.object({
  live: z.array(EngineMetricsModel),
  stored: z.array(EngineMetricsSummaryModel),
})

export type EngineBacklog = z.infer<typeof EngineBacklogModel>
export const EngineBacklogModel = z.object({
  records: z.number(),
  memory_bytes: z.number(),
  spool_bytes: z.number(),
  dropped: z.record(z.string(), z.number()),
  corrupt: z.number(),
  unreadable: z.number(),
})

export type EngineSnapshot = z.infer<typeof EngineSnapshotModel>
export const EngineSnapshotModel = z.object({
  version: z.string(),
  python: z.string(),
  started: z.string().nullable(),
  metrics: EngineMetricsModel.nullable(),
  backlog: EngineBacklogModel.nullable(),
})

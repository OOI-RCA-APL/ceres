import type { MaybeRef } from 'vue'
import * as z from 'zod'

import { type StreamOptions, useClient } from '@/api/client'
import { LevelModel } from '@/api/shared'
import { dataloader } from '@/utilities'

/** The calendar span a bucketed count groups by, in UTC. */
export type RecordCountBucket = 'hour' | 'day' | 'month'

export type RecordCount = z.infer<typeof RecordCountModel>
export const RecordCountModel = z.object({
  /** The bucket's start, ISO 8601 in UTC. */
  start: z.string(),
  /** Set for log entries, which count per level. */
  level: LevelModel.optional(),
  count: z.number(),
})

/** A column an aggregate splits its totals by. */
export type RecordDimension = z.infer<typeof RecordDimensionModel>
export const RecordDimensionModel = z.enum(['level', 'direction', 'type', 'connection'])

/** Statistics of the numbers one particle data field holds, which combine exactly across spans. */
export type RecordFieldStatistics = z.infer<typeof RecordFieldStatisticsModel>
export const RecordFieldStatisticsModel = z.object({
  /** How many records hold a number in the field. */
  count: z.number(),
  sum: z.number(),
  minimum: z.number().nullable(),
  maximum: z.number().nullable(),
})

/** How many records a span holds, with their payload size on messages and a field's statistics
where asked. */
export type RecordTotals = z.infer<typeof RecordTotalsModel>
export const RecordTotalsModel = z.object({
  count: z.number(),
  bytes: z.number().optional(),
  field: RecordFieldStatisticsModel.optional(),
})

/** One calendar bucket of an aggregate, its ends clipped to the window. */
export type RecordAggregateBucket = z.infer<typeof RecordAggregateBucketModel>
export const RecordAggregateBucketModel = RecordTotalsModel.extend({
  start: z.string(),
  end: z.string(),
  /** The value of each `by` dimension, `null` for a record naming no connection. */
  key: z.partialRecord(RecordDimensionModel, z.string().nullable()).optional(),
})

/** The totals of a stored record query, per bucket holding records and over its whole window. */
export type RecordAggregate = z.infer<typeof RecordAggregateModel>
export const RecordAggregateModel = z.object({
  /** The window's inclusive start, `null` when the filter sets none. */
  after: z.string().nullable(),
  /** The window's exclusive end, the server's clock when the filter sets none. */
  before: z.string(),
  every: z.enum(['hour', 'day', 'month']).nullable(),
  buckets: z.array(RecordAggregateBucketModel),
  total: RecordTotalsModel,
})

/** What an aggregate computes beyond the filter selecting its records. */
export type RecordAggregateRequest = {
  every?: RecordCountBucket
  by?: RecordDimension[]
  /** The dotted path of a particle data field to take number statistics of. */
  field?: string
}

/** Shared `getAll`, `countEvery`, `aggregate` and `useStream` for a record endpoint (alerts, logs,
messages, particles).

Bulk fetches skip zod parsing and freeze rows instead, since parsing every row of a large result
costs more than it protects, while streamed rows are parsed one at a time.
*/
export function recordEndpoint<TRecord, TFilter>(path: string, model: z.ZodType<TRecord>) {
  const client = useClient()

  async function getAll(filter: TFilter): Promise<TRecord[]> {
    return (
      await client.get(path, {
        query: filter as Record<string, unknown>,
      })
    ).map(Object.freeze)
  }

  /** Count what `filter` matches per `every` bucket, oldest first. */
  async function countEvery(every: RecordCountBucket, filter: TFilter): Promise<RecordCount[]> {
    return await client.get(`${path}/count`, {
      query: { ...(filter as Record<string, unknown>), every },
      parse: z.array(RecordCountModel),
    })
  }

  /** Total what `filter` matches over its window and per `every` bucket. Exact, so a large window
  takes as long as the server needs, and `signal` abandons the request. */
  async function aggregate(
    filter: TFilter,
    request: RecordAggregateRequest = {},
    signal?: AbortSignal,
  ): Promise<RecordAggregate> {
    return await client.get(`${path}/aggregate`, {
      query: { ...(filter as Record<string, unknown>), ...request },
      parse: RecordAggregateModel,
      init: { signal },
    })
  }

  function useStream(
    filter: MaybeRef<TFilter>,
    onReceive: (current: TRecord) => unknown,
    options?: StreamOptions,
  ) {
    client.useStream({
      stream: {
        path,
        query: filter,
      },
      parse: model,
      onReceive,
      ...options,
    })
  }

  return {
    getAll: dataloader<typeof getAll, TRecord[]>(getAll),
    countEvery,
    aggregate,
    useStream,
  }
}

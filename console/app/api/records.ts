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

/** Shared `getAll`, `countEvery` and `useStream` for a record endpoint (alerts, logs, messages,
particles).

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
    useStream,
  }
}

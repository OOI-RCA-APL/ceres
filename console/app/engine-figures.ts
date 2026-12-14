import { computed } from 'vue'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import { useEngineMetricsHistory } from '@/data-loading'
import { usePreferences } from '@/preferences'
import { duration } from '@/time'

const refetchInterval = duration(5, 's').asMilliseconds()

/** The engine's snapshot, refreshed each measurement and shared by every caller under one query. */
export function useEngineSnapshot() {
  const engine = useEngine()
  const snapshotQuery = useQuery({
    queryKey: ['engine'],
    queryFn: () => engine.snapshot(),
    refetchInterval,
  })

  return computed(() => snapshotQuery.data.value ?? null)
}

/** The engine's snapshot and its metrics over the statistics span, refreshed each measurement.

Every caller shares the same two queries, so an Engine page and any number of metrics widgets
fetch them once.
*/
export function useEngineFigures() {
  const preferences = usePreferences()
  const snapshot = useEngineSnapshot()

  return {
    snapshot,
    metrics: computed(() => snapshot.value?.metrics ?? null),
    history: useEngineMetricsHistory(() => preferences.statisticsSpan),
  }
}

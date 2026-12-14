import { computed } from 'vue'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import { usePreferences } from '@/preferences'
import { statisticsSpanStart } from '@/statistics-span'
import { duration } from '@/time'

const refetchInterval = duration(5, 's').asMilliseconds()

/** The engine's snapshot and its metrics over the statistics span, refreshed each measurement.

Every caller shares the same two queries, so an Engine page and any number of metrics widgets
fetch them once.
*/
export function useEngineFigures() {
  const engine = useEngine()
  const preferences = usePreferences()

  const snapshotQuery = useQuery({
    queryKey: ['engine'],
    queryFn: () => engine.snapshot(),
    refetchInterval,
  })

  const metricsQuery = useQuery({
    queryKey: computed(() => ['engine-metrics', preferences.statisticsSpan]),
    queryFn: () => engine.metrics(statisticsSpanStart(preferences.statisticsSpan)),
    refetchInterval,
    placeholderData: (previous) => previous,
  })

  const snapshot = computed(() => snapshotQuery.data.value ?? null)

  return {
    snapshot,
    metrics: computed(() => snapshot.value?.metrics ?? null),
    history: computed(() => metricsQuery.data.value ?? null),
  }
}

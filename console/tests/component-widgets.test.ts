import { describe, expect, it } from 'vitest'

import {
  componentMetricsSources,
  componentMetricsWidgets,
  componentRecordsWidgets,
} from '@/component-widgets'
import { dataSourceName } from '@/data-sources'

const shown = {
  connections: [{ name: 'serial', bytes: 10, messages: 2, reconnects: 0, last_received: null }],
  runs: [
    { kind: 'procedure' as const, name: 'echo', count: 1, failures: 0, seconds: 1, longest: 1 },
  ],
}

describe("a component section's workspace copy", () => {
  it('reads each column the "Metrics" section lists, connection by connection and run by run', () => {
    expect(componentMetricsSources('@rig', shown).map(dataSourceName)).toEqual([
      'Bytes Received (serial)',
      'Messages Received (serial)',
      'Reconnects (serial)',
      'Runs (echo)',
      'Failures (echo)',
      'Average Run (echo)',
      'Longest Run (echo)',
    ])
    expect(componentMetricsWidgets('@rig', { connections: [], runs: [] })).toEqual([])
  })

  it("counts the component's own records through the standard address filter", () => {
    const [chart] = componentRecordsWidgets('@rig')

    expect(chart).toMatchObject({ type: 'chart', name: 'Records' })
    const sources = chart?.type === 'chart' ? chart.entries.map((entry) => entry.source) : []
    expect(sources).toHaveLength(4)
    for (const source of sources) {
      expect(source).toMatchObject({
        kind: 'records',
        query: [{ field: 'address', operator: 'eq', value: '@rig' }],
      })
    }
  })
})

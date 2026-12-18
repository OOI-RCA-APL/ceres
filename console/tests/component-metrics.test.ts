import { describe, expect, it } from 'vitest'

import {
  type ComponentMetricsReading,
  type ComponentRuns,
  sumComponentMetrics,
} from '@/api/component-metrics'

function reading(
  timestamp: string,
  bytes: number,
  lastReceived: string | null,
  run: Partial<ComponentRuns>,
): ComponentMetricsReading {
  return {
    timestamp,
    connections: [{ name: 'data', bytes, messages: 1, reconnects: 1, last_received: lastReceived }],
    runs: [{ kind: 'job', name: 'poll', count: 1, failures: 0, seconds: 1, longest: 1, ...run }],
  }
}

describe('sumComponentMetrics', () => {
  it('adds up stored and live readings per connection and per run', () => {
    const sums = sumComponentMetrics({
      stored: [reading('2026-01-01T00:00:00Z', 10, '2026-01-01T00:00:30Z', { failures: 1 })],
      live: [
        reading('2026-01-01T01:00:00Z', 5, null, { seconds: 3, longest: 3 }),
        reading('2026-01-01T01:00:05Z', 1, '2026-01-01T01:00:06Z', { kind: 'routine' }),
      ],
    })

    expect(sums.connections).toEqual([
      {
        name: 'data',
        bytes: 16,
        messages: 3,
        reconnects: 3,
        last_received: '2026-01-01T01:00:06Z',
      },
    ])
    expect(sums.runs).toEqual([
      { kind: 'job', name: 'poll', count: 2, failures: 1, seconds: 4, longest: 3 },
      { kind: 'routine', name: 'poll', count: 1, failures: 0, seconds: 1, longest: 1 },
    ])
  })
})

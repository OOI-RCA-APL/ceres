import { describe, expect, it } from 'vitest'

import type { DataSeries } from '@/data-loading'
import type { ComponentDataSource, EngineDataSource, ParticleDataSource } from '@/data-sources'
import {
  combinedFieldStatistics,
  fieldStatistics,
  particleSplit,
  seriesStatistics,
} from '@/data-table'

const totals = (connection: string | null, sum: number, minimum: number, maximum: number) => ({
  connection,
  totals: { count: 2, field: { count: 2, sum, minimum, maximum } },
})

const level: ParticleDataSource = {
  kind: 'particle',
  type: 'reading',
  field: 'level',
  connection: { kind: 'all' },
}

const cpu: EngineDataSource = { kind: 'engine', metric: 'process-cpu' }
const runs: ComponentDataSource = { kind: 'component', address: '@device', metric: 'runs' }

const series = (values: number[], extra: Partial<DataSeries> = {}): DataSeries => ({
  points: values.map((value, index) => ({ start: index, end: index + 1, value, weight: 1 })),
  available: true,
  observedAt: values.length,
  ...extra,
})

describe('particleSplit', () => {
  it('splits by declared and found connections, records naming none last', () => {
    expect(particleSplit(['a'], [totals(null, 1, 0, 1), totals('b', 1, 0, 1)])).toEqual([
      'a',
      'b',
      null,
    ])
  })

  it('leaves an entry of one source whole', () => {
    expect(particleSplit([], [totals('a', 1, 0, 1)])).toEqual([])
    expect(particleSplit(['a'], [totals('a', 1, 0, 1)])).toEqual([])
  })
})

describe('combinedFieldStatistics', () => {
  it('combines connections exactly', () => {
    expect(combinedFieldStatistics([totals('a', 4, 1, 3), totals('b', 10, 2, 8)])).toEqual({
      count: 4,
      sum: 14,
      minimum: 1,
      maximum: 8,
    })
  })
})

describe('fieldStatistics', () => {
  it('reads the mean and extremes, and refuses a total of a level', () => {
    const { statistics, missing } = fieldStatistics(
      level,
      { count: 4, sum: 14, minimum: 1, maximum: 8 },
      ['average', 'minimum', 'maximum', 'total'],
    )
    expect(statistics).toEqual({ average: 3.5, minimum: 1, maximum: 8 })
    expect(missing).toEqual({ total: 'A level does not add up over time.' })
  })

  it('explains a field that held no numbers', () => {
    expect(fieldStatistics(level, null, ['average']).missing).toEqual({
      average: 'The field held no numbers over the span.',
    })
  })
})

describe('seriesStatistics', () => {
  it('leaves out the minimum the engine does not keep', () => {
    const { statistics, missing } = seriesStatistics(cpu, series([10, 30]), ['average', 'minimum'])
    expect(statistics).toEqual({ average: 20 })
    expect(missing).toEqual({ minimum: 'This history keeps no minimum.' })
  })

  it('reads an empty span as a total of zero, and gives a total no average', () => {
    const { statistics, missing } = seriesStatistics(runs, series([]), ['total', 'average'])
    expect(statistics).toEqual({ total: 0 })
    expect(missing).toEqual({ average: 'A total has no average over one span.' })
  })

  it('never reads an unmeasured source as zero', () => {
    const { statistics, missing } = seriesStatistics(runs, series([], { available: false }), [
      'total',
    ])
    expect(statistics).toEqual({})
    expect(missing).toEqual({ total: 'Nothing measures this here.' })
  })
})

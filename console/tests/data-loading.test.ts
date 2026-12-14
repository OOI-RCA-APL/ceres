import { describe, expect, it } from 'vitest'

import type { ComponentMetricsHistory, ComponentMetricsReading } from '@/api/component-metrics'
import type { EngineMetrics, EngineMetricsSummary } from '@/api/engine-metrics'
import type { RecordAggregate } from '@/api/records'
import {
  aggregateSeries,
  componentSeries,
  dataReading,
  dataStatistics,
  engineSeries,
  fieldSeries,
} from '@/data-loading'
import { dataCapabilities } from '@/data-sources'
import type { ComponentDataSource, EngineDataSource, RecordsDataSource } from '@/data-sources'

const minute = 60_000
const at = (minutes: number) => new Date(minutes * minute).toISOString()

const spread = (average: number, maximum: number) => ({ average, maximum })

function summary(minutes: number, cpu: number, measurements = 12): EngineMetricsSummary {
  return {
    timestamp: at(minutes),
    measurements,
    process_cpu: spread(cpu, cpu + 10),
    process_memory: spread(100, 100),
    system_cpu: spread(0, 0),
    system_memory: spread(0, 0),
    database_cpu: null,
    database_memory: null,
    memory_total: 1000,
    database_size: 50,
    disks: [{ mount_point: '/', used: 5, total: 10 }],
  }
}

function measurement(minutes: number, cpu: number): EngineMetrics {
  return {
    timestamp: at(minutes),
    process: { cpu, memory: 100 },
    system: { cpu: 0, memory: 0 },
    memory_total: 1000,
    database_size: 50,
    database_server: null,
    disks: [{ mount_point: '/', used: 5, total: 10 }],
    tables: [{ name: 'logs', bytes: 7, rows: null }],
  }
}

const processCpu: EngineDataSource = { kind: 'engine', metric: 'process-cpu' }

describe('engineSeries', () => {
  const history = {
    stored: [summary(0, 10), summary(1, 20), summary(2, 99)],
    live: [measurement(2, 40)],
  }

  it('leaves out a stored period the live measurements cover', () => {
    const series = engineSeries(processCpu, history)

    expect(series.points.map((point) => point.value)).toEqual([10, 20, 40])
    expect(series.points[1]).toMatchObject({ start: minute, end: 2 * minute, maximum: 30 })
    expect(series.observedAt).toBe(2 * minute)
  })

  it('weighs each period by its measurements and takes maxima only where kept', () => {
    const statistics = dataStatistics(
      engineSeries(processCpu, history),
      dataCapabilities(processCpu),
    )

    expect(statistics.average).toBeCloseTo((10 * 12 + 20 * 12 + 40) / 25)
    expect(statistics.maximum).toBe(40)
    expect(statistics.minimum).toBeUndefined()
  })

  it('takes no minimum from points that each average several measurements', () => {
    const series = engineSeries(processCpu, history)
    const statistics = dataStatistics(series, {
      ...dataCapabilities(processCpu),
      statistics: ['minimum'],
    })

    expect(statistics).toEqual({})
  })

  it('has no values for a database server the engine does not measure', () => {
    const series = engineSeries({ kind: 'engine', metric: 'database-cpu' }, history)

    expect(series).toMatchObject({ points: [], available: false, observedAt: null })
  })

  it('reads a table size from the live measurements alone', () => {
    const source: EngineDataSource = { kind: 'engine', metric: 'table-size', table: 'logs' }

    expect(engineSeries(source, history).points.map((point) => point.value)).toEqual([7])
  })
})

function reading(
  minutes: number,
  parts: Partial<ComponentMetricsReading>,
): ComponentMetricsReading {
  return { timestamp: at(minutes), connections: [], runs: [], ...parts }
}

const run = (name: string, count: number, seconds: number, longest: number) => ({
  kind: 'job' as const,
  name,
  count,
  failures: 0,
  seconds,
  longest,
})

const connection = (name: string, bytes: number) => ({
  name,
  bytes,
  messages: 1,
  reconnects: 0,
  last_received: null,
})

describe('componentSeries', () => {
  const history: ComponentMetricsHistory = {
    stored: [
      reading(0, { runs: [run('sync', 2, 4, 3), run('scan', 1, 10, 10)] }),
      reading(1, { connections: [connection('alpha', 5), connection('beta', 7)] }),
    ],
    live: [reading(2, { runs: [run('sync', 1, 2, 2)] })],
  }

  it("sums one connection's bytes, leaving out readings without it", () => {
    const source: ComponentDataSource = {
      kind: 'component',
      address: '@device',
      metric: 'received-bytes',
      connection: 'beta',
    }

    expect(componentSeries(source, history).points).toEqual([
      { start: minute, end: 2 * minute, value: 7, weight: 1 },
    ])
  })

  it("averages one run's duration through its totals, not its per-reading averages", () => {
    const source: ComponentDataSource = {
      kind: 'component',
      address: '@device',
      metric: 'average-run',
      run: { kind: 'job', name: 'sync' },
    }
    const series = componentSeries(source, history)

    expect(series.points.map((point) => point.value)).toEqual([2, 2])
    expect(dataStatistics(series, dataCapabilities(source)).average).toBe(6 / 3)
  })

  it('takes the longest run across every run when none is chosen', () => {
    const source: ComponentDataSource = {
      kind: 'component',
      address: '@device',
      metric: 'longest-run',
    }

    expect(dataStatistics(componentSeries(source, history), dataCapabilities(source))).toEqual({
      maximum: 10,
    })
  })
})

function aggregate(buckets: RecordAggregate['buckets']): RecordAggregate {
  return { after: at(0), before: at(120), every: 'hour', buckets, total: { count: 0 } }
}

const messages = (measure: 'count' | 'bytes' | 'average-size'): RecordsDataSource => ({
  kind: 'records',
  family: 'messages',
  measure,
  filter: {},
  query: [],
})

describe('aggregateSeries', () => {
  const answer = aggregate([
    { start: at(0), end: at(60), count: 2, bytes: 10 },
    { start: at(60), end: at(90), count: 8, bytes: 70 },
  ])

  it('gives each bucket its clipped ends', () => {
    expect(aggregateSeries(messages('count'), answer).points).toEqual([
      { start: 0, end: 60 * minute, value: 2, weight: 1 },
      { start: 60 * minute, end: 90 * minute, value: 8, weight: 1 },
    ])
  })

  it('totals bytes and averages size over every message, not per bucket', () => {
    const bytes = aggregateSeries(messages('bytes'), answer)
    const size = aggregateSeries(messages('average-size'), answer)

    expect(dataStatistics(bytes, dataCapabilities(messages('bytes'))).total).toBe(80)
    expect(dataStatistics(size, dataCapabilities(messages('average-size')))).toEqual({
      average: 8,
    })
  })
})

describe('fieldSeries', () => {
  it('means each bucket and keeps its exact extrema', () => {
    const series = fieldSeries(
      aggregate([
        {
          start: at(0),
          end: at(60),
          count: 3,
          field: { count: 2, sum: 6, minimum: 1, maximum: 5 },
        },
        {
          start: at(60),
          end: at(120),
          count: 1,
          field: { count: 0, sum: 0, minimum: null, maximum: null },
        },
        {
          start: at(60),
          end: at(120),
          count: 4,
          field: { count: 4, sum: 4, minimum: 0, maximum: 2 },
        },
      ]),
    )
    const statistics = dataStatistics(series, {
      numeric: true,
      unit: null,
      semantics: 'gauge',
      statistics: ['average', 'minimum', 'maximum'],
    })

    expect(series.points.map((point) => point.value)).toEqual([3, 1])
    expect(statistics).toEqual({ average: 10 / 6, minimum: 0, maximum: 5 })
  })
})

describe('dataReading', () => {
  const answer = aggregate([
    { start: at(0), end: at(60), count: 2, bytes: 10 },
    { start: at(60), end: at(90), count: 8, bytes: 70 },
  ])

  it("reads a gauge's latest value, wherever the window starts", () => {
    const history = { stored: [summary(0, 10)], live: [measurement(1, 40)] }
    const reading = dataReading(processCpu, engineSeries(processCpu, history), 99 * minute)

    expect(reading).toMatchObject({ value: 40, observedAt: minute, available: true })
  })

  it('totals only what started inside the window', () => {
    const source = messages('count')

    expect(dataReading(source, aggregateSeries(source, answer), 0).value).toBe(10)
    expect(dataReading(source, aggregateSeries(source, answer), 30 * minute).value).toBe(8)
  })

  it('reads a ratio through its parts over the window', () => {
    const source = messages('average-size')

    expect(dataReading(source, aggregateSeries(source, answer), 0).value).toBe(8)
  })

  it('has no value before anything was read', () => {
    expect(dataReading(processCpu, undefined, 0)).toMatchObject({
      value: undefined,
      observedAt: null,
    })
  })

  it('totals a window holding no records as zero', () => {
    const source = messages('count')

    expect(dataReading(source, aggregateSeries(source, aggregate([])), 0).value).toBe(0)
  })

  it('reads nothing, never zero, from what the engine does not measure', () => {
    const source: EngineDataSource = { kind: 'engine', metric: 'database-cpu' }
    const series = engineSeries(source, { stored: [], live: [measurement(1, 40)] })

    expect(dataReading(source, series, 0)).toMatchObject({ value: undefined, available: false })
  })
})

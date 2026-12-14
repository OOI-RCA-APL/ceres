import { describe, expect, it } from 'vitest'

import { DataSourceModel, dataCapabilities, dataSourceName } from '@/data-sources'
import { type ChartWidget, type MeterWidget, WidgetModel } from '@/workspace/models'

const chart = {
  id: 'chart',
  type: 'chart',
  decimals: 4,
  flipY: true,
  unit: 'm',
  particles: [
    {
      address: '@device',
      type: 'reading',
      connection: 'alpha',
      series: [
        { id: 'one', field: 'level', label: 'Level', color: '#112233', type: 'bar' },
        { field: 'depth', type: 'line' },
      ],
    },
    { address: '@device', type: 'status', series: [{ id: 'two', field: 'state' }] },
  ],
}

const read = <Kind>(stored: unknown) => WidgetModel.parse(stored) as Kind

describe('a stored chart naming particles', () => {
  it('reads one entry per series, keeping IDs, labels, colors and connections', () => {
    const { entries } = read<ChartWidget>(chart)

    expect(entries.map((entry) => entry.id)).toEqual(['one', 'chart-0-1', 'two'])
    expect(entries[0]).toMatchObject({ label: 'Level', color: '#112233' })
    expect(
      entries.map((entry) => entry.source.kind === 'particle' && entry.source.connection),
    ).toEqual([{ kind: 'named', name: 'alpha' }, { kind: 'named', name: 'alpha' }, { kind: 'all' }])
  })

  it('keeps each series shape under its entry ID and its axis as the left axis', () => {
    const parsed = read<ChartWidget>(chart)

    expect(parsed.seriesTypes).toEqual({ one: 'bar', 'chart-0-1': 'line' })
    expect(parsed.axis).toEqual({ fromZero: false, decimals: 4, flipY: true, unit: 'm' })
    expect(parsed).not.toHaveProperty('particles')
  })

  it('reads the same on every parse, and the same again once written back', () => {
    const parsed = read<ChartWidget>(chart)

    expect(read<ChartWidget>(chart)).toEqual(parsed)
    expect(read<ChartWidget>(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed)
  })

  it('reads a chart with no groups as no entries', () => {
    expect(read<ChartWidget>({ id: 'chart', type: 'chart' }).entries).toEqual([])
  })
})

describe('a stored meter naming particle fields', () => {
  it('reads them and their connection as its source', () => {
    const meter = read<MeterWidget>({
      id: 'meter',
      type: 'meter',
      particleAddress: '@device',
      particleType: 'reading',
      particleField: 'level',
      particleConnection: 'beta',
    })

    expect(meter.source).toMatchObject({
      kind: 'particle',
      type: 'reading',
      field: 'level',
      connection: { kind: 'named', name: 'beta' },
    })
    expect(meter.over).toBe('1h')
  })

  it('stays unconfigured when it names nothing', () => {
    expect(read<MeterWidget>({ id: 'meter', type: 'meter' }).source).toBeNull()
  })
})

describe('dataSourceName', () => {
  it('names a source by what it measures', () => {
    expect(
      dataSourceName({
        kind: 'records',
        family: 'messages',
        measure: 'average-size',
        filter: {},
        query: [],
      }),
    ).toBe('Average Message Size')
    expect(dataSourceName({ kind: 'engine', metric: 'disk-used', mount: '/data' })).toBe(
      'Disk Used (/data)',
    )
  })
})

describe('DataSourceModel', () => {
  it('keeps unattributed apart from every connection', () => {
    const read = (connection: unknown) =>
      DataSourceModel.parse({ kind: 'particle', address: '@device', connection })

    expect(read({ kind: 'unattributed' })).not.toEqual(read({ kind: 'all' }))
  })

  it.each([
    ['a payload measure on logs', { kind: 'records', family: 'logs', measure: 'bytes' }],
    ['a disk without its mount', { kind: 'engine', metric: 'disk-used' }],
    ['a table size without its table', { kind: 'engine', metric: 'table-size' }],
    ['an unknown component metric', { kind: 'component', address: '@a', metric: 'unknown' }],
  ])('refuses %s', (_, source) => {
    expect(DataSourceModel.safeParse(source).success).toBe(false)
  })

  it('reads a message payload measure', () => {
    const source = DataSourceModel.parse({
      kind: 'records',
      family: 'messages',
      measure: 'average-size',
      filter: { prefix: 'GET' },
    })

    expect(dataCapabilities(source)).toMatchObject({ unit: 'bytes', semantics: 'ratio' })
  })
})

describe('dataCapabilities', () => {
  it.each([
    [{ kind: 'records', family: 'alerts', measure: 'count' }, 'count', 'total'],
    [{ kind: 'engine', metric: 'process-cpu' }, 'percent', 'gauge'],
    [{ kind: 'engine', metric: 'disk-used', mount: 'data' }, 'bytes', 'gauge'],
    [{ kind: 'component', address: '@a', metric: 'average-run' }, 'seconds', 'ratio'],
    [{ kind: 'particle', address: '@a', type: 'reading', field: 'level' }, null, 'gauge'],
  ])('reads %o as %s %s', (source, unit, semantics) => {
    expect(dataCapabilities(DataSourceModel.parse(source))).toMatchObject({ unit, semantics })
  })

  it('offers no minimum for engine figures, whose summaries store none', () => {
    const source = DataSourceModel.parse({ kind: 'engine', metric: 'system-memory' })

    expect(dataCapabilities(source).statistics).not.toContain('minimum')
  })
})

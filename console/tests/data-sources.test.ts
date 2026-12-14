import { describe, expect, it } from 'vitest'

import {
  DataEntriesModel,
  DataSourceModel,
  dataCapabilities,
  entriesFromLegacyChart,
  seriesTypesFromLegacyChart,
  sourceFromLegacyMeter,
} from '@/data-sources'

const chart = {
  id: 'chart',
  type: 'chart',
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

describe('entriesFromLegacyChart', () => {
  it('makes one entry per series, keeping IDs, labels, colors and connections', () => {
    const entries = DataEntriesModel.parse(entriesFromLegacyChart(chart))

    expect(entries.map((entry) => entry.id)).toEqual(['one', 'chart-0-1', 'two'])
    expect(entries[0]).toMatchObject({ label: 'Level', color: '#112233' })
    expect(
      entries.map((entry) => entry.source.kind === 'particle' && entry.source.connection),
    ).toEqual([{ kind: 'named', name: 'alpha' }, { kind: 'named', name: 'alpha' }, { kind: 'all' }])
  })

  it('yields equal entries on every read', () => {
    expect(entriesFromLegacyChart(chart)).toEqual(entriesFromLegacyChart(chart))
  })

  it('keeps each series shape under its entry ID', () => {
    expect(seriesTypesFromLegacyChart(chart)).toEqual({
      one: 'bar',
      'chart-0-1': 'line',
      two: undefined,
    })
  })

  it('reads a chart with no groups as no entries', () => {
    expect(entriesFromLegacyChart({ id: 'chart', type: 'chart' })).toEqual([])
  })
})

describe('sourceFromLegacyMeter', () => {
  it('reads the particle fields and connection', () => {
    const source = DataSourceModel.parse(
      sourceFromLegacyMeter({
        particleAddress: '@device',
        particleType: 'reading',
        particleField: 'level',
        particleConnection: 'beta',
      }),
    )

    expect(source).toMatchObject({
      kind: 'particle',
      type: 'reading',
      field: 'level',
      connection: { kind: 'named', name: 'beta' },
    })
  })

  it('leaves a meter naming nothing unconfigured', () => {
    expect(sourceFromLegacyMeter({ type: 'meter' })).toBeNull()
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

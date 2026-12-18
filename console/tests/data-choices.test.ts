import { describe, expect, it } from 'vitest'

import { Address } from '@/api/address'
import type { ComponentInfo, ProcedureInfo } from '@/api/components'
import type { EngineMetrics } from '@/api/engine-metrics'
import { chartAccepts } from '@/chart-entries'
import { choiceMatches, componentChoices, engineChoices, recordsChoices } from '@/data-choices'
import { formatDataValue } from '@/data-format'
import { dataEntry, recordsSource, type DataSource } from '@/data-sources'
import { chartWidgetFor, meterWidgetsFor, namedBySource, tableWidgetFor } from '@/data-widgets'
import { compileQuery } from '@/filters/compile'
import { createCondition } from '@/filters/model'

const device = (connections: string[], procedures: string[] = []): ComponentInfo => ({
  name: 'device',
  address: Address.parse('@device'),
  tags: [],
  components: [],
  particles: [],
  mounts: [],
  connections: connections.map((name) => ({
    name,
    label: null,
    description: null,
    uri: 'tcp://a',
  })),
  procedures: procedures.map((name) => ({ name }) as ProcedureInfo),
})

const usage = { cpu: 1, memory: 2 }

const metrics = (server: boolean): EngineMetrics => ({
  timestamp: '2026-12-01T00:00:00Z',
  process: usage,
  system: usage,
  memory_total: 8,
  database_size: 4,
  database_server: server ? usage : null,
  disks: [{ mount_point: '/data', used: 1, total: 2 }],
  tables: [{ name: 'logs', bytes: 3, rows: null }],
})

const cpu: DataSource = { kind: 'engine', metric: 'process-cpu' }
const messages = recordsSource('messages')
const field: DataSource = {
  kind: 'particle',
  address: '@device',
  type: 'reading',
  field: 'level',
  connection: { kind: 'all' },
}

describe('records choices', () => {
  it('measure messages by count and payload, and count every other family, unfiltered', () => {
    const choices = recordsChoices()

    expect(choices.map((choice) => choice.title)).toEqual([
      'Messages',
      'Message Bytes',
      'Average Message Size',
      'Particles',
      'Alerts',
      'Log Entries',
    ])
    expect(choices.map((choice) => choice.source)).toContainEqual({
      kind: 'records',
      family: 'alerts',
      measure: 'count',
      filter: {},
      query: [],
    })
  })

  it('count only the messages a payload prefix selects', () => {
    const source = recordsSource('messages')
    source.query = [createCondition('data', 'starts-with', '$GP')]

    expect(compileQuery(source.query)).toEqual({
      where: JSON.stringify({ data: { 'starts-with': '$GP' } }),
    })
  })
})

describe('engine choices', () => {
  it('offer the database server only when the engine measures one', () => {
    const metricsOf = (server: boolean) =>
      engineChoices(metrics(server)).map((choice) => choice.source)

    expect(metricsOf(false)).not.toContainEqual({ kind: 'engine', metric: 'database-cpu' })
    expect(metricsOf(true)).toContainEqual({ kind: 'engine', metric: 'database-cpu' })
  })

  it('name each disk and table rather than indexing them', () => {
    const named = engineChoices(metrics(false)).filter((choice) => choice.detail != null)

    expect(named.map((choice) => choice.source)).toEqual([
      { kind: 'engine', metric: 'disk-used', mount: '/data' },
      { kind: 'engine', metric: 'table-size', table: 'logs' },
    ])
  })

  it('offer the process figures before the snapshot lands', () => {
    expect(engineChoices(null).map((choice) => choice.title)).toContain('Engine CPU')
  })
})

describe('component choices', () => {
  const connectionsOf = (component: ComponentInfo) =>
    componentChoices(component)
      .filter((choice) => choice.source.kind === 'component' && choice.title === 'Bytes Received')
      .map((choice) => choice.detail)

  it('offer every connection together, then each, when there are several', () => {
    expect(connectionsOf(device(['one', 'two']))).toEqual(['All Connections', 'one', 'two'])
  })

  it('offer a lone connection by name, so a source keeps it as more are added', () => {
    expect(connectionsOf(device(['one']))).toEqual(['one'])
  })

  it('offer runs together and per declared procedure', () => {
    const runs = componentChoices(device([], ['ping']))
      .filter((choice) => choice.title === 'Runs')
      .map((choice) => choice.source)

    expect(runs).toEqual([
      { kind: 'component', address: '@device', metric: 'runs', run: null },
      {
        kind: 'component',
        address: '@device',
        metric: 'runs',
        run: { kind: 'procedure', name: 'ping' },
      },
    ])
  })

  it('match a search on the connection as well as the title', () => {
    const [choice] = componentChoices(device(['alpha']))

    expect(choice != null && choiceMatches(choice, 'alp')).toBe(true)
  })
})

describe('chart eligibility', () => {
  it('refuses a third unit and takes one already plotted', () => {
    const entries = [dataEntry(cpu), dataEntry(messages)]

    expect(chartAccepts(entries, [field])).toBe(false)
    expect(chartAccepts(entries, [{ kind: 'engine', metric: 'system-cpu' }])).toBe(true)
  })
})

describe('a value read out of a source', () => {
  it('carries its unit, a duration in milliseconds under a second', () => {
    expect(formatDataValue(0.006, 'seconds', 2)).toBe('6 ms')
    expect(formatDataValue(2.5, 'seconds', 2)).toBe('2.5 s')
    expect(formatDataValue(2048, 'bytes', 2)).toBe('2.0 KiB')
  })
})

describe('widgets built from sources', () => {
  it('name a chart of one source after it and leave several on the default', () => {
    expect(chartWidgetFor([namedBySource(cpu)])?.name).toBe('Engine CPU')
    expect(chartWidgetFor([namedBySource(cpu), namedBySource(messages)])?.name).toBe('Chart')
    expect(chartWidgetFor([])).toBeNull()
  })

  it('build one meter per source, each reading it', () => {
    const meters = meterWidgetsFor([namedBySource(cpu), namedBySource(messages)])

    expect(meters.map((meter) => [meter.name, meter.source])).toEqual([
      ['Engine CPU', cpu],
      ['Messages', messages],
    ])
  })

  it('build one table with a row per source, whatever their units', () => {
    const table = tableWidgetFor([
      namedBySource(cpu),
      namedBySource(messages),
      namedBySource(field),
    ])

    expect(table?.name).toBe('Table')
    expect(table?.entries.map((entry) => entry.source)).toEqual([cpu, messages, field])
    expect(tableWidgetFor([namedBySource(cpu)])?.name).toBe('Engine CPU')
    expect(tableWidgetFor([])).toBeNull()
  })
})

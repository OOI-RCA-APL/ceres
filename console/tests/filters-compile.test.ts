import { describe, expect, it } from 'vitest'

import { compileQuery, hasValue, seedQueryFromFilter } from '@/filters/compile'
import type { CompiledFilter } from '@/filters/compile'
import {
  dataFieldDefinitions,
  defaultTextField,
  definitionKey,
  definitionsFor,
  definitionsForColumn,
  describeDefinition,
  filterDefinitions,
  getFilterDefinition,
  matchDefinitions,
} from '@/filters/definitions'
import { createBlock, createCondition, filterQueryModel } from '@/filters/model'
import type { FilterItem } from '@/filters/model'

/** The `where` tree a compiled filter carries, parsed. */
function where(compiled: CompiledFilter): unknown {
  return JSON.parse(compiled.where as string)
}

/** A query's conditions as `field operator value`, blocks as their joiner around their
children, the form these tests read. */
function written(items: FilterItem[]): unknown[] {
  return items.map((item) =>
    'op' in item
      ? { [item.op]: written(item.children) }
      : `${item.field} ${item.operator} ${String(item.value)}`,
  )
}

describe('the registry', () => {
  it('resolves every declared field', () => {
    for (const definition of filterDefinitions) {
      expect(getFilterDefinition(definition.field)).toBe(definition)
    }
  })

  it('returns null for a data field or an unknown one', () => {
    expect(getFilterDefinition('data.depth')).toBeNull()
  })

  it('offers each record kind only its own fields', () => {
    const fields = definitionsFor('logs').map((definition) => definition.field)

    expect(fields).toEqual(['content', 'address', 'level', 'timestamp', 'age'])
  })

  it('drives header quick filters off the same definitions', () => {
    const fields = (column: string) =>
      definitionsForColumn('messages', column).map((definition) => definition.field)

    expect(fields('timestamp')).toEqual(['timestamp', 'age'])
    expect(fields('data')).toEqual(['data'])
  })

  it("searches a record kind's own text, and none in JSON data", () => {
    expect(defaultTextField('messages')).toBe('data')
    expect(defaultTextField('logs')).toBe('content')
    expect(defaultTextField('particles')).toBeNull()
  })

  it('ranks prefix matches over substring matches, through aliases', () => {
    expect(matchDefinitions(definitionsFor('alerts'), 'lev')[0]!.field).toBe('level')
    expect(matchDefinitions(definitionsFor('messages'), 'since')[0]!.field).toBe('timestamp')
  })

  it('offers each declared data field under its type, compared by its JSON kind', () => {
    const definitions = dataFieldDefinitions([
      {
        type: 'reading',
        connections: [],
        fields: [
          { name: 'depth', schema: { type: 'number' } },
          { name: 'mode', schema: { type: 'string', enum: ['idle', 'run'] } },
          { name: 'note', schema: { type: 'string' } },
        ],
      },
      { type: 'status', connections: [], fields: [{ name: 'depth', schema: { type: 'integer' } }] },
    ])

    expect(
      definitions.map((definition) => [definitionKey(definition), describeDefinition(definition)]),
    ).toEqual([
      ['reading/data.depth', 'Reading › Depth'],
      ['reading/data.mode', 'Reading › Mode'],
      ['reading/data.note', 'Reading › Note'],
      ['status/data.depth', 'Status › Depth'],
    ])
    expect(definitions.map((definition) => definition.operators)).toEqual([
      ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'exists'],
      ['eq', 'ne', 'exists'],
      ['eq', 'ne', 'contains', 'starts-with', 'ends-with', 'exists'],
      ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'exists'],
    ])
    expect(matchDefinitions(definitions, 'dep').map(definitionKey)).toEqual([
      'reading/data.depth',
      'status/data.depth',
    ])
  })

  describe('ranking record fields against data fields', () => {
    const offered = [
      ...definitionsFor('particles'),
      ...dataFieldDefinitions([
        {
          type: 'reading',
          connections: [],
          fields: [
            { name: 'address', schema: { type: 'string' } },
            { name: 'depth', schema: { type: 'number' } },
            { name: 'stamp', schema: { type: 'string' } },
          ],
        },
      ]),
    ]
    const ranked = (search: string) => matchDefinitions(offered, search).map(definitionKey)
    const data = ['reading/data.address', 'reading/data.depth', 'reading/data.stamp']

    it('puts every record field the search matches first', () => {
      expect(ranked('addr')).toEqual(['address', 'reading/data.address'])
      // Inside "Timestamp" is still ahead of the data field the search begins.
      expect(ranked('stamp')).toEqual(['timestamp', 'reading/data.stamp'])
    })

    it('follows the record fields with every data field on a portion of the word data', () => {
      expect(ranked('da')).toEqual(data)
      const messages = [...definitionsFor('messages'), ...offered]
      expect(matchDefinitions(messages, 'd').slice(0, 2).map(definitionKey)).toEqual([
        'data',
        'direction',
      ])
      expect(matchDefinitions(messages, 'd').slice(-3).map(definitionKey)).toEqual(data)
    })

    it('matches only data fields by what follows `data.`', () => {
      expect(ranked('data.')).toEqual(data)
      expect(ranked('data.dep')).toEqual(['reading/data.depth'])
    })
  })
})

describe('hasValue', () => {
  it('treats null, undefined, and blank text as unset', () => {
    expect([null, undefined, '', '  ', 'x', 0, false].map(hasValue)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ])
  })
})

describe('compileQuery', () => {
  it('joins root conditions in one where tree', () => {
    const compiled = compileQuery([
      createCondition('content', 'contains', 'error'),
      createCondition('level', 'ge', 'warning'),
    ])

    expect(where(compiled)).toEqual({
      and: [{ content: { contains: 'error' } }, { level: { ge: 'warning' } }],
    })
  })

  it('lifts the first root address out for the workspace to resolve', () => {
    const compiled = compileQuery([
      createCondition('address', 'eq', 'sonde'),
      createCondition('type', 'eq', 'reading'),
    ])

    expect(compiled.address).toBe('sonde')
    expect(where(compiled)).toEqual({ type: { eq: 'reading' } })
  })

  it('resolves the address selectors inside the tree', () => {
    const compiled = compileQuery(
      [
        createBlock('or', [
          createCondition('address', 'eq', 'a'),
          createCondition('address', 'eq', 'b'),
        ]),
      ],
      (selector) => `@rack.${selector}`,
    )

    expect(where(compiled)).toEqual({
      or: [{ address: { eq: '@rack.a' } }, { address: { eq: '@rack.b' } }],
    })
  })

  it('drops conditions with no value yet, and blocks left empty', () => {
    const compiled = compileQuery([
      createCondition('content', 'contains', ''),
      createBlock('or', [createCondition('level', 'eq', null)]),
      createCondition('direction', 'eq', 'send'),
    ])

    expect(where(compiled)).toEqual({ direction: { eq: 'send' } })
    expect(compileQuery([createCondition('content', 'contains', ' ')])).toEqual({})
  })

  it('nests blocks, collapsing one with a single child', () => {
    const compiled = compileQuery([
      createBlock('or', [
        createCondition('level', 'eq', 'error'),
        createBlock('and', [
          createCondition('level', 'eq', 'warning'),
          createBlock('or', [createCondition('content', 'contains', 'disk')]),
        ]),
      ]),
    ])

    expect(where(compiled)).toEqual({
      or: [
        { level: { eq: 'error' } },
        { and: [{ level: { eq: 'warning' } }, { content: { contains: 'disk' } }] },
      ],
    })
  })

  it('compiles a data field and every operator by name', () => {
    const compiled = compileQuery([
      createCondition('data.depth', 'gt', 10),
      createCondition('data.alarm', 'exists', true),
    ])

    expect(where(compiled)).toEqual({
      and: [{ 'data.depth': { gt: 10 } }, { 'data.alarm': { exists: true } }],
    })
  })
})

describe('stored queries of the earlier kind-and-value conditions', () => {
  it('read as field, operator and value, keeping their blocks', () => {
    const query = filterQueryModel('alerts').parse([
      { id: 'a', kind: 'min_level', value: 'warning' },
      { id: 'b', op: 'or', children: [{ id: 'c', kind: 'type_contains', value: 'disk' }] },
      { id: 'd', kind: 'after', value: '2026-01-01T00:00:00Z' },
    ])

    expect(written(query)).toEqual([
      'level ge warning',
      { or: ['type contains disk'] },
      'timestamp ge 2026-01-01T00:00:00Z',
    ])
  })

  it('drop a condition with no counterpart, such as a search of JSON data', () => {
    const query = filterQueryModel('particles').parse([
      { kind: 'data_contains', value: '7' },
      { kind: 'after_hour', value: 6 },
      { kind: 'type', value: 'reading' },
    ])

    expect(written(query)).toEqual(['type eq reading'])
  })

  it('read the text search of the record kind they belong to', () => {
    expect(written(filterQueryModel('messages').parse([{ kind: 'prefix', value: 'OK' }]))).toEqual([
      'data starts-with OK',
    ])
    expect(written(filterQueryModel('logs').parse([{ kind: 'suffix', value: '.' }]))).toEqual([
      'content ends-with .',
    ])
  })
})

describe('seedQueryFromFilter', () => {
  it('seeds a query from the flat filter of a workspace saved before the bar', () => {
    const query = seedQueryFromFilter(
      { max_level: 'info', prefix: 'engine', after_hour: 6, timespan: 'PT1H', contains: '' },
      'logs',
    )

    expect(written(query)).toEqual(['level le info', 'content starts-with engine', 'age le PT1H'])
  })
})

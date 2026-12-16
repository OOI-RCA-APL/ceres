import { describe, expect, it } from 'vitest'

import { compileQuery, hasValue, seedQueryFromFilter } from '@/filters/compile'
import type { CompiledFilter } from '@/filters/compile'
import {
  defaultTextField,
  definitionsFor,
  definitionsForColumn,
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

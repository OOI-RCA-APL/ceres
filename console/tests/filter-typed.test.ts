import { describe, expect, it } from 'vitest'

import { dataFieldDefinitions, definitionsFor } from '@/filters/definitions'
import { readTypedConditions, typedValue } from '@/filters/typed'

const reading = {
  type: 'reading',
  fields: [
    { name: 'depth', schema: { type: 'number' } },
    { name: 'site', schema: { type: 'string' } },
  ],
  connections: [],
}

const definitions = [
  ...definitionsFor('particles'),
  ...definitionsFor('logs').filter((definition) => !definition.kinds.includes('particles')),
  ...dataFieldDefinitions([reading as never]),
]

/** The first reading of `text` as a field, an operator and the rest. */
function read(text: string) {
  const [first] = readTypedConditions(text, definitions)
  return first == null ? null : [first.definition.field, first.operator, first.valueText]
}

describe('readTypedConditions', () => {
  it.each([
    ['time >= 2026-12-01', ['timestamp', 'ge', '2026-12-01']],
    ['timestamp>=2026-12-01', ['timestamp', 'ge', '2026-12-01']],
    ['timestamp =>', ['timestamp', 'ge', '']],
    ['level >= warning', ['level', 'ge', 'warning']],
    ['level ≥ warning', ['level', 'ge', 'warning']],
    ['level is not error', ['level', 'ne', 'error']],
    ['level != error', ['level', 'ne', 'error']],
    ['type starts with rea', ['type', 'starts-with', 'rea']],
    ['type starts-with rea', ['type', 'starts-with', 'rea']],
    ['type STARTS_WITH rea', ['type', 'starts-with', 'rea']],
    ['type starts rea', ['type', 'starts-with', 'rea']],
    ['type sta', ['type', 'starts-with', '']],
    ['type reading', ['type', 'eq', 'reading']],
    ['after 2026-12-01', ['timestamp', 'gt', '2026-12-01']],
    ['depth > 10', ['data.depth', 'gt', '10']],
    ['data.depth > 10', ['data.depth', 'gt', '10']],
    ['site exists', ['data.site', 'exists', '']],
  ])('reads %j', (text, expected) => {
    expect(read(text)).toEqual(expected)
  })

  it('offers a begun operator beside the same words read as a value', () => {
    const readings = readTypedConditions('type sta', definitions).map(
      (condition) => `${condition.operator} ${condition.valueText}`,
    )
    expect(readings).toEqual(['starts-with ', 'eq sta'])
  })

  it('leaves a field named alone, or an operator the field does not take', () => {
    expect(read('level ')).toBeNull()
    expect(readTypedConditions('time contains x', definitions)).toEqual([
      expect.objectContaining({ operator: 'ge', valueText: 'contains x' }),
    ])
  })

  it('does not read a type name as each of its fields', () => {
    expect(read('reading > 10')).toBeNull()
  })
})

describe('typedValue', () => {
  const [depth, site] = dataFieldDefinitions([reading as never])
  const level = definitions.find((definition) => definition.field === 'level')!
  const time = definitions.find((definition) => definition.field === 'timestamp')!

  it('parses a value for its field, or refuses one that is not', () => {
    expect(typedValue(depth!, '10.5')).toBe(10.5)
    expect(typedValue(depth!, 'deep')).toBeUndefined()
    expect(typedValue(site!, 'north')).toBe('north')
    expect(typedValue(level, 'WARNING')).toBe('warning')
    expect(typedValue(time, '2026-12-01')).toBe('2026-12-01')
    expect(typedValue(time, 'soon')).toBeUndefined()
  })
})

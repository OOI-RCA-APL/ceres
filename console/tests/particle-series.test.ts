import { describe, expect, it } from 'vitest'

import type { DataEntry } from '@/data-sources'
import {
  duplicateEntry,
  entryFieldKey,
  type ParticleFieldRef,
  particleEntry,
  toggleParticleField,
} from '@/particle-series'

const address = '@sensor'

/** `name` of `address`'s `type`, on `connection` when given. */
function field(type: string, name: string, connection: string | null = null): ParticleFieldRef {
  return { address, type, connection, field: name }
}

const plotted = (entries: DataEntry[]) => entries.map(entryFieldKey)

describe('toggleParticleField', () => {
  it('adds an entry plotting a field toggled on, after the others', () => {
    const first = toggleParticleField([], field('temperature', 'celsius'), true)
    const result = toggleParticleField(first, field('temperature', 'humidity'), true)

    expect(plotted(result)).toEqual([
      '@sensor|temperature||celsius',
      '@sensor|temperature||humidity',
    ])
    expect(result[0]).toBe(first[0])
  })

  it('does not plot a field already toggled on twice', () => {
    const entries = [particleEntry(field('temperature', 'celsius'))]

    expect(toggleParticleField(entries, field('temperature', 'celsius'), true)).toEqual(entries)
  })

  it('removes every entry plotting a field toggled off, leaving the rest', () => {
    const other = particleEntry(field('humidity', 'percent'))
    const celsius = particleEntry(field('temperature', 'celsius'))
    const entries = [celsius, other, { ...celsius, id: 'copy' }]

    expect(toggleParticleField(entries, field('temperature', 'celsius'), false)).toEqual([other])
  })

  it('keeps one connection of a type apart from another', () => {
    const first = toggleParticleField([], field('pressure', 'value', 'one'), true)
    const result = toggleParticleField(first, field('pressure', 'value', 'two'), true)

    expect(
      result.map((entry) => entry.source.kind === 'particle' && entry.source.connection),
    ).toEqual([
      { kind: 'named', name: 'one' },
      { kind: 'named', name: 'two' },
    ])
    expect(toggleParticleField(result, field('pressure', 'value', 'one'), false)).toEqual([
      result[1],
    ])
  })
})

describe('duplicateEntry', () => {
  it('copies an entry under its own ID and without its color, right after it', () => {
    const colored = { ...particleEntry(field('temperature', 'celsius')), color: '#112233' }
    const other = particleEntry(field('humidity', 'percent'))
    const result = duplicateEntry([colored, other], colored.id)

    expect(result).toHaveLength(3)
    expect(result[1]).toMatchObject({ source: colored.source, color: null })
    expect(result[1]!.id).not.toBe(colored.id)
    expect(result[2]).toBe(other)
  })
})

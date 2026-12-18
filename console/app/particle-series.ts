import { v7 } from 'uuid'

import { AddressSelector } from '@/api/address'
import { dataEntry } from '@/data-sources'
import type { DataConnection, DataEntry, ParticleDataSource } from '@/data-sources'

/** One field of one declared particle type on one connection, as the picker selects them.
`connection` is null for a type no connection is known to produce. */
export type ParticleFieldRef = {
  address: string
  type: string
  connection: string | null
  field: string
}

/** One declared particle type of one address on one connection, as the picker's type headers
stand for. */
export type ParticleTypeRef = {
  address: string
  type: string
  connection: string | null
}

/** The key a selection tracks a type under, unique across the whole tree. A type with no
connection keeps the key it had before connections were told apart, which remembered tree
expansion is stored under. */
export function typeRefKey(ref: ParticleTypeRef): string {
  const base = `${ref.address}|${ref.type}`
  return ref.connection == null ? base : `${base}|${ref.connection}`
}

/** The key a selection tracks a field under, unique across the whole tree. */
export function fieldRefKey(ref: ParticleFieldRef): string {
  return `${typeRefKey(ref)}||${ref.field}`
}

/** The connection a picker row stands for as a source's selection: the one it names, or every
connection for a type no connection is known to produce. */
export function connectionFor(connection: string | null): DataConnection {
  return connection == null ? { kind: 'all' } : { kind: 'named', name: connection }
}

/** The connection name a source's selection narrows to, `null` when it reads every connection or
only particles no connection produced. */
export function connectionName(connection: DataConnection): string | null {
  return connection.kind === 'named' ? connection.name : null
}

/** The particle source `ref` names. */
export function particleSource(ref: ParticleFieldRef): ParticleDataSource {
  return {
    kind: 'particle',
    address: new AddressSelector(ref.address),
    type: ref.type,
    field: ref.field,
    connection: connectionFor(ref.connection),
  }
}

/** The picker row `source` stands for, `null` for a source naming no concrete field or reading only
particles no connection produced, which no row offers. */
export function particleFieldRef(source: ParticleDataSource): ParticleFieldRef | null {
  if (source.address == null || source.type == null || source.field == null) {
    return null
  }

  if (source.connection.kind === 'unattributed') {
    return null
  }

  return {
    address: source.address.toString(),
    type: source.type,
    connection: connectionName(source.connection),
    field: source.field,
  }
}

/** The picker key of the field `entry` plots, `null` where it plots no particle field. */
export function entryFieldKey(entry: DataEntry): string | null {
  if (entry.source.kind !== 'particle') {
    return null
  }

  const ref = particleFieldRef(entry.source)
  return ref == null ? null : fieldRefKey(ref)
}

/** A new entry plotting `ref`. */
export function particleEntry(ref: ParticleFieldRef, label: string | null = null): DataEntry {
  return dataEntry(particleSource(ref), label)
}

/** Turn `ref`'s field on or off: an entry plotting it is added at the end, or every entry plotting
it is removed. Other entries keep their order. */
export function toggleParticleField(
  entries: readonly DataEntry[],
  ref: ParticleFieldRef,
  value: boolean,
): DataEntry[] {
  const key = fieldRefKey(ref)
  const plotted = entries.some((entry) => entryFieldKey(entry) === key)
  if (value) {
    return plotted ? [...entries] : [...entries, particleEntry(ref)]
  }

  return entries.filter((entry) => entryFieldKey(entry) !== key)
}

/** A copy of the entry with ID `id`, under an ID of its own and without its color so it takes the
next of the palette, placed right after the original. */
export function duplicateEntry(entries: readonly DataEntry[], id: string): DataEntry[] {
  const index = entries.findIndex((entry) => entry.id === id)
  const original = entries[index]
  if (original == null) {
    return [...entries]
  }

  const copy = { ...original, id: v7(), color: null }
  return [...entries.slice(0, index + 1), copy, ...entries.slice(index + 1)]
}

import { useIntervalFn } from '@vueuse/core'
import { computed, watch } from 'vue'

import { useClient } from '@/api/client'
import type { Stream } from '@/api/client'
import { useEngine } from '@/api/engine'
import { ParticleModel } from '@/api/particles'
import type { Particle } from '@/api/particles'
import type { DataValue } from '@/chart'
import type { DataConnection, ParticleDataSource } from '@/data-sources'
import { connectionLabel } from '@/particle-types'
import { duration, useTime, utc } from '@/time'
import type { TimeBounds, TimeRange } from '@/time-range'
import { debouncedComputed } from '@/utilities'
import { useWorkspace } from '@/workspace'

/** One plotted point, its time in milliseconds and its value. */
export type ParticlePoint = [number, DataValue]

/** A particle source the history loads, by the ID its lines are drawn under. */
export type ParticleHistoryEntry = { id: string; source: ParticleDataSource }

/** The least and greatest value a line holds. */
export type ParticleExtent = { min: number; max: number }

/** One line the history draws: an entry, or one connection of an entry whose type several
connections produce, which never blend into one line. */
export type ParticleLine = {
  id: string
  entry: ParticleHistoryEntry
  /** The connection the line draws, `null` for an entry drawn as one line. */
  connection: string | null
  /** The connection's name as shown, `null` for an entry drawn as one line. */
  connectionLabel: string | null
}

/** The value a particle's `field` plots as, a boolean as 1 or 0, or undefined when it cannot
plot. */
export function plotValue(particle: Particle, field: string): DataValue {
  const value = particle.data[field]
  if (typeof value === 'boolean') {
    return Number(value)
  }

  return typeof value === 'number' || typeof value === 'string' ? value : undefined
}

/** The connection a line for records naming no connection is keyed by. */
const unattributed = ''

/** Entries reading the same address, type and connections, which share one fetch and one stream. */
type ParticleGroup = {
  key: string
  address: ParticleDataSource['address']
  type: string | null
  connection: DataConnection
  entries: ParticleHistoryEntry[]
}

function connectionKey(connection: DataConnection): string {
  return connection.kind === 'named' ? `named:${connection.name}` : connection.kind
}

/** The connection a query asks for, `null` for every connection's records. Records naming no
connection have no query of their own, so an unattributed group reads every record and keeps
those. */
function queriedConnection(connection: DataConnection): string | null {
  return connection.kind === 'named' ? connection.name : null
}

function admits(connection: DataConnection, particle: Particle): boolean {
  return connection.kind !== 'unattributed' || particle.connection == null
}

/** What a line of one load or of the stream adds, keyed by its group and record ID, since the
load in flight may return the same record. */
type ParticleArrival = { record: string; line: string; point: ParticlePoint }

/** A chart's particle lines over a time range: loaded per range, extended live and pruned.

The lines live outside the reactive graph, since a record arriving must redraw its lines without
rebuilding anything around them. `onDraw` asks the owner to draw the lines named, or every line
when none are. Only the latest load writes, and a record the load and the stream both deliver
appears once.
*/
export function useParticleHistory(options: {
  entries: () => ParticleHistoryEntry[]
  range: () => TimeRange
  bounds: () => TimeBounds
  /** Whether the owner can draw, which a load waits for. */
  enabled: () => boolean
  onDraw: (ids?: string[]) => void
}) {
  const engine = useEngine()
  const client = useClient()
  const time = useTime()
  const workspace = useWorkspace()

  const isLive = $computed(() => options.range().mode === 'live')

  const groups = $computed(() => {
    const byKey = new Map<string, ParticleGroup>()
    for (const entry of options.entries()) {
      const { address, type, connection } = entry.source
      const key = `${address?.toString() ?? ''}|${type ?? ''}|${connectionKey(connection)}`
      const group = byKey.get(key)
      if (group == null) {
        byKey.set(key, { key, address, type: type ?? null, connection, entries: [entry] })
      } else {
        group.entries.push(entry)
      }
    }

    return [...byKey.values()]
  })

  /** The connections found producing each type beyond what it declares, by `address|type`, with
  `unattributed` standing for records that name none.

  The fallback for a type declaring no connections, where only a load reveals what its records
  carry, and for a connection that starts producing after the declaration was read. A type one
  connection produces is never split and costs no extra query.
  */
  const foundConnections = $ref<Record<string, string[]>>({})

  function typeKey(group: ParticleGroup): string {
    return `${group.address?.toString() ?? ''}|${group.type ?? ''}`
  }

  /** The connections a group's type declares, deciding the split before any records load. */
  function declaredConnections(group: ParticleGroup): string[] {
    const address = workspace.resolveAddress(group.address)
    if (address == null || group.type == null) {
      return []
    }

    return (
      engine.components.get(address.toString())?.particles.find((type) => type.type === group.type)
        ?.connections ?? []
    )
  }

  function knownConnections(group: ParticleGroup): string[] {
    return [
      ...new Set([...declaredConnections(group), ...(foundConnections[typeKey(group)] ?? [])]),
    ]
  }

  /** The connections a group draws a line each for, empty where it draws one line per entry. Only
  a group reading every connection splits, and one carrying several never blends them. */
  function splitFor(group: ParticleGroup): string[] {
    if (group.connection.kind !== 'all') {
      return []
    }

    const known = knownConnections(group)
    return known.length > 1 ? known : []
  }

  /** Note that `group`'s type has produced on `connection`, splitting it once it carries two. */
  function discover(group: ParticleGroup, connection: string) {
    const key = typeKey(group)
    if (!knownConnections(group).includes(connection)) {
      foundConnections[key] = [...(foundConnections[key] ?? []), connection]
    }
  }

  function lineId(entry: ParticleHistoryEntry, connection: string | null): string {
    return connection == null ? entry.id : `${entry.id}|${connection}`
  }

  function labelOf(group: ParticleGroup, connection: string): string {
    if (connection === unattributed) {
      return 'Unattributed'
    }

    const address = workspace.resolveAddress(group.address)?.toString() ?? null
    return address == null ? connection : connectionLabel(engine, address, connection)
  }

  /** Every line drawn, in entry order, a split entry's connections in the order found. */
  const lines = $computed(() => {
    const byEntry = new Map<string, ParticleLine[]>()
    for (const group of groups) {
      const connections = splitFor(group)
      for (const entry of group.entries) {
        byEntry.set(
          entry.id,
          connections.length === 0
            ? [{ id: entry.id, entry, connection: null, connectionLabel: null }]
            : connections.map((connection) => ({
                id: lineId(entry, connection),
                entry,
                connection,
                connectionLabel: labelOf(group, connection),
              })),
        )
      }
    }

    return options.entries().flatMap((entry) => byEntry.get(entry.id) ?? [])
  })

  const lineIds = $computed(() => new Set(lines.map((line) => line.id)))

  /** What each line holds, oldest first. */
  const plotted: Record<string, ParticlePoint[]> = {}

  /** Each line's extent, whatever the legend hides, by line ID.

  Held rather than derived, an axis asking for it on every render and a sweep of every record
  costing far too much there. Folded forward as records arrive and recomputed only where they are
  replaced or dropped. Replaced whole on a change, being a shallow ref over a few lines.
  */
  let extents = $shallowRef<ReadonlyMap<string, ParticleExtent>>(new Map())

  function foldedExtent(previous: ParticleExtent | undefined, points: ParticlePoint[]) {
    let next = previous ?? null
    for (const [, value] of points) {
      const current = Number(value)
      if (!Number.isFinite(current)) {
        continue
      }

      next =
        next == null
          ? { min: current, max: current }
          : { min: Math.min(next.min, current), max: Math.max(next.max, current) }
    }

    return next
  }

  function foldExtent(id: string, points: ParticlePoint[]) {
    const next = foldedExtent(extents.get(id), points)
    if (next != null) {
      extents = new Map(extents).set(id, next)
    }
  }

  function recomputeExtent() {
    const next = new Map<string, ParticleExtent>()
    for (const id in plotted) {
      const extent = foldedExtent(undefined, plotted[id]!)
      if (extent != null) {
        next.set(id, extent)
      }
    }

    extents = next
  }

  /** The extent the lines of the entries named in `entryIds` reach together, null before any
  holds a value. */
  function extentOf(entryIds: ReadonlySet<string>): ParticleExtent | null {
    let found: ParticleExtent | null = null
    for (const line of lines) {
      const extent = entryIds.has(line.entry.id) ? extents.get(line.id) : undefined
      if (extent != null) {
        found =
          found == null
            ? extent
            : { min: Math.min(found.min, extent.min), max: Math.max(found.max, extent.max) }
      }
    }

    return found
  }

  /** Add `points` to line `id`. Lines stay in time order, which pruning and drawing rely on and a
  record arriving late breaks, so such a batch sorts its line again. */
  function append(id: string, points: ParticlePoint[]) {
    if (points.length === 0) {
      return
    }

    const line = (plotted[id] ??= [])
    let previous = line.at(-1)?.[0] ?? -Infinity
    let ordered = true
    for (const [at] of points) {
      ordered &&= at >= previous
      previous = at
    }

    line.push(...points)
    if (!ordered) {
      line.sort((first, second) => first[0] - second[0])
    }

    foldExtent(id, points)
  }

  /** The points `particle` adds to `group`'s lines on `connection`, `null` for unsplit lines. */
  function pointsOf(group: ParticleGroup, particle: Particle, connection: string | null) {
    const at = utc(particle.timestamp).valueOf()
    return group.entries.flatMap((entry) => {
      const field = entry.source.field
      const value = field == null ? undefined : plotValue(particle, field)
      return value === undefined ? [] : [{ line: lineId(entry, connection), point: [at, value] }]
    }) as { line: string; point: ParticlePoint }[]
  }

  function collect(
    into: Record<string, ParticlePoint[]>,
    group: ParticleGroup,
    particles: Particle[],
    connection: string | null,
  ) {
    for (const particle of particles) {
      for (const { line, point } of pointsOf(group, particle, connection)) {
        ;(into[line] ??= []).push(point)
      }
    }
  }

  /** The records `group` holds on `connection` within `window`, which every group of one load
  shares so they all cover the same span. */
  async function fetchParticles(
    group: ParticleGroup,
    connection: string | null,
    window: TimeBounds,
    live: boolean,
  ) {
    return await engine.particles.getAll({
      address: workspace.resolveAddress(group.address),
      type: group.type,
      connection,
      after: utc(window.start).toISOString(),
      // Subsampling buckets a closed range, so a live load closes it at the moment it loads and
      // the stream carries on from there.
      before: utc(live ? Date.now() : window.end).toISOString(),
      // Subsampling keeps one record per time bucket, so a query covering several connections
      // would thin them against each other. One query per drawn line keeps each whole.
      subsample: 5000,
      limit: 5000,
    })
  }

  /** Counts load requests, bumped as soon as what the chart shows changes, so a load answering
  after a later request writes nothing, even one answering while the next waits out its delay. */
  let generation = 0
  let isLoading = $ref(true)

  /** The records the latest load drew, which an arrival it also returned skips. */
  let loadedRecords = new Set<string>()

  let pending: ParticleArrival[] = []

  /** Load every group's records for the current range, returning whether this load is still the
  latest once it finishes. */
  async function load(): Promise<boolean> {
    const loaded = ++generation
    const window = options.bounds()
    const live = isLive
    const records = new Set<string>()

    async function fetchGroup(group: ParticleGroup, connection: string | null) {
      const particles = (await fetchParticles(group, connection, window, live)).filter((particle) =>
        admits(group.connection, particle),
      )
      for (const particle of particles) {
        records.add(`${group.key}|${particle.id}`)
      }

      return particles
    }

    const loads = await Promise.all(
      groups.map(async (group) => {
        const data: Record<string, ParticlePoint[]> = {}
        if (!options.enabled()) {
          return data
        }

        const unfiltered = await fetchGroup(group, queriedConnection(group.connection))
        if (group.connection.kind === 'all') {
          for (const particle of unfiltered) {
            discover(group, particle.connection ?? unattributed)
          }
        }

        const connections = splitFor(group)
        if (connections.length === 0) {
          collect(data, group, unfiltered, null)
          return data
        }

        // These records came thinned against each other, so each connection is asked for alone.
        // Records naming none have no query of their own and come from the unfiltered load.
        const split = await Promise.all(
          connections
            .filter((connection) => connection !== unattributed)
            .map(async (connection) => [connection, await fetchGroup(group, connection)] as const),
        )
        for (const [connection, particles] of split) {
          collect(data, group, particles, connection)
        }

        if (connections.includes(unattributed)) {
          const bare = unfiltered.filter((particle) => particle.connection == null)
          collect(data, group, bare, unattributed)
        }

        return data
      }),
    )

    if (loaded !== generation) {
      return false
    }

    for (const id in plotted) {
      plotted[id] = []
    }

    for (const data of loads) {
      for (const [id, points] of Object.entries(data)) {
        plotted[id] = points
      }
    }

    loadedRecords = records
    recomputeExtent()
    options.onDraw()
    return true
  }

  let lastApplied = $shallowRef(time.now)

  function applyPending() {
    const batches = new Map<string, ParticlePoint[]>()
    for (const arrival of pending) {
      if (!loadedRecords.has(arrival.record)) {
        batches.set(arrival.line, [...(batches.get(arrival.line) ?? []), arrival.point])
      }
    }

    pending = []
    for (const [id, points] of batches) {
      append(id, points)
    }

    if (batches.size > 0) {
      options.onDraw([...batches.keys()])
    }

    lastApplied = time.now
  }

  const applyInterval = duration(0.5, 'seconds').asMilliseconds()

  watch(
    () => time.now,
    () => {
      if (!isLoading && time.now.diff(lastApplied) >= applyInterval) {
        applyPending()
      }
    },
  )

  // Compared as text rather than as a fresh array, which is a new object on every read and so
  // reports a change whenever anything touches the entries, reloading lines that never moved and
  // discarding the records waiting to be drawn. A live range is keyed by its span alone, since its
  // ends move with every tick.
  const rangeKey = $computed(() => {
    const range = options.range()
    return range.mode === 'live' ? `live|${range.span}` : `fixed|${range.start}|${range.end}`
  })

  const entriesKey = $computed(() => JSON.stringify(options.entries()))

  // A group splitting in two loads each connection's records apart.
  const splitKey = $computed(() => JSON.stringify(groups.map(splitFor)))

  watch([() => entriesKey, () => rangeKey], () => {
    isLoading = true
    generation += 1
  })

  watch(
    [
      options.enabled,
      debouncedComputed(() => entriesKey, 1000),
      debouncedComputed(() => rangeKey, 250),
      () => splitKey,
    ],
    async () => {
      // Nothing to load into yet. The flag starts set, and leaving it set here would hold off
      // every later batch of records, since applying them waits on the load finishing.
      if (!options.enabled()) {
        isLoading = false
        return
      }

      isLoading = true
      pending = []
      // `load` takes the next generation, and only the latest load clears the flag, so an earlier
      // one finishing never shows the lines as loaded while a later one is still out.
      const loading = generation + 1
      try {
        if (await load()) {
          applyPending()
        }
      } finally {
        if (loading === generation) {
          isLoading = false
        }
      }
    },
    { immediate: true },
  )

  // Records older than a live range are dropped rather than left to grow without bound, the lines
  // being open for as long as the workspace is.
  function prune() {
    if (!isLive) {
      return
    }

    const start = options.bounds().start
    const dropped: string[] = []
    for (const id in plotted) {
      const line = plotted[id]!
      let index = 0
      while (index < line.length && line[index]![0] < start) {
        index++
      }

      if (index > 0) {
        plotted[id] = line.slice(index)
        dropped.push(id)
      }
    }

    if (dropped.length > 0) {
      recomputeExtent()
      options.onDraw(dropped)
    }
  }

  useIntervalFn(prune, duration(1, 'minute').asMilliseconds())

  client.useStream({
    stream: computed(() =>
      groups.map((group, index) => ({
        id: String(index),
        path: '/api/particles',
        query: {
          address: workspace.resolveAddress(group.address),
          type: group.type,
          connection: queriedConnection(group.connection),
        },
      })),
    ),
    parse: ParticleModel,
    onReceive: (particle: Particle, stream: Stream) => {
      // A fixed range holds what it loaded, so it keeps no backlog of what arrives meanwhile.
      if (!options.enabled() || !isLive) {
        return
      }

      const group = groups[Number(stream.id)]
      // A late or replayed record from before the window would never be pruned behind newer ones
      // and could hold the extent for the window's whole length.
      const at = utc(particle.timestamp).valueOf()
      if (group == null || at < options.bounds().start || !admits(group.connection, particle)) {
        return
      }

      // A record on a connection the group had not seen splits it, which reloads every line.
      const connection = particle.connection ?? unattributed
      if (group.connection.kind === 'all') {
        discover(group, connection)
      }

      const line = splitFor(group).includes(connection) ? connection : null
      for (const { line: id, point } of pointsOf(group, particle, line)) {
        pending.push({ record: `${group.key}|${particle.id}`, line: id, point })
      }
    },
  })

  return {
    /** What each line holds, read by the owner when it draws. */
    plotted,
    lines: computed(() => lines),
    lineIds: computed(() => lineIds),
    extentOf,
    isLoading: computed(() => isLoading),
  }
}

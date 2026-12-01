<script lang="ts" setup>
import { useIntervalFn } from '@vueuse/core'
import type { TooltipComponentFormatterCallbackParams } from 'echarts'
import { computed, watch, watchEffect } from 'vue'

import { useClient } from '@/api/client'
import type { Stream } from '@/api/client'
import { useEngine } from '@/api/engine'
import { ParticleModel } from '@/api/particles'
import type { Particle } from '@/api/particles'
import { anchoredAtZero, chartPalette } from '@/chart'
import type { DataValue, Option } from '@/chart'
import CChart from '@/components/c-chart.vue'
import { html, type SafeHtml, trusted } from '@/html'
import icons from '@/icons'
import { connectionLabel, useDerivedChartUnit } from '@/particle-types'
import { formatParticleValue } from '@/particle-values'
import { usePreferences } from '@/preferences'
import { duration, useTime, utc } from '@/time'
import {
  boundsOf,
  fixedRange,
  storedRange,
  type TimeBounds,
  type TimeRange,
  useTimeRangeViews,
} from '@/time-range'
import { debouncedComputed, formatNumber, toTitle } from '@/utilities'
import { useWorkspace } from '@/workspace'
import type {
  ChartWidget,
  ChartWidgetParticle,
  ChartWidgetSeries,
  ChartWidgetSeriesType,
} from '@/workspace'

const { widget, preview = false } = defineProps<{
  widget: ChartWidget
  preview?: boolean
}>()

const emit = defineEmits<{
  /** The empty chart's "Choose Data" asks for the settings that choose it. */
  settingsRequested: []
}>()

const engine = useEngine()
const client = useClient()
const time = useTime()
const workspace = useWorkspace()
const preferences = usePreferences()

type DataEntry = [number, DataValue]
type Data = Record<string, DataEntry[]>

/** The value a record's `field` plots as, a boolean as 1 or 0, or undefined when it cannot plot. */
function plotValue(particle: Particle, field: string): DataValue {
  const value = particle.data[field]
  if (typeof value === 'boolean') {
    return Number(value)
  }

  return typeof value === 'number' || typeof value === 'string' ? value : undefined
}

let instance = $shallowRef<InstanceType<typeof CChart> | null>(null)
let isInitialized = $ref(false)
let isLoading = $ref(true)

/** A record that arrived live and waits for the next batch, keyed by its group's position and its
ID, since the load in flight may return it too. */
type Arrival = { record: string; line: string; entry: DataEntry }
let pending: Arrival[] = []

/** The records the latest load drew, by the same key, which an arrival it also returned skips. */
let loadedRecords = new Set<string>()

// What each series holds, owned here rather than read back from the chart, whose own copy an
// option rebuild replaces. Plain arrays, off the reactive graph, since a record arriving must
// redraw two lines and not rebuild the option around them.
const plotted: Data = {}

/** The extent across every plotted series, whatever the legend hides.

Held rather than derived, the axis asking for it on every render and a full sweep of the
records being far too much to spend there. Folded forward as records arrive and recomputed
only where they are replaced or dropped.
*/
let allExtent = $shallowRef<{ min: number; max: number } | null>(null)

function foldExtent(entries: DataEntry[]) {
  let extent = allExtent
  for (const [, value] of entries) {
    const current = Number(value)
    if (!Number.isFinite(current)) {
      continue
    }

    extent =
      extent == null
        ? { min: current, max: current }
        : { min: Math.min(extent.min, current), max: Math.max(extent.max, current) }
  }

  allExtent = extent
}

function recomputeExtent() {
  allExtent = null
  for (const id in plotted) {
    foldExtent(plotted[id]!)
  }
}

/** The connections found producing each group's type beyond what it declares, by `address|type`,
with `unattributed` standing for records that name none.

The fallback for a type declaring no connections, where only an unfiltered load reveals what
its records carry, and for a connection that starts producing after the declaration was read.
A type one connection produces is never split and costs no extra query.
*/
const splitConnections = $ref<Record<string, string[]>>({})

/** The key a split group's line for records naming no connection is drawn under. */
const unattributed = ''

function groupKey(particle: ChartWidgetParticle): string {
  return `${particle.address?.toString() ?? ''}|${particle.type ?? ''}`
}

/** The connections the group's type declares its records carry, deciding the split before
any records load. */
function declaredConnections(particle: ChartWidgetParticle): string[] {
  const address = workspace.resolveAddress(particle.address)
  if (address == null || particle.type == null) {
    return []
  }

  return (
    engine.components.get(address.toString())?.particles.find((type) => type.type === particle.type)
      ?.connections ?? []
  )
}

/** The connections a group's type is known to carry, declared or found. */
function knownConnections(particle: ChartWidgetParticle): string[] {
  return [
    ...new Set([...declaredConnections(particle), ...(splitConnections[groupKey(particle)] ?? [])]),
  ]
}

/** The connections a group draws a line each for, empty where it draws one line for all. A
group narrowed to one connection never splits, and one carrying several never blends them. */
function splitFor(particle: ChartWidgetParticle): string[] {
  if (particle.connection != null) {
    return []
  }

  const known = knownConnections(particle)
  return known.length > 1 ? known : []
}

/** Note that `particle`'s group has seen `connection`, splitting it once it carries two. */
function discover(particle: ChartWidgetParticle, connection: string) {
  const key = groupKey(particle)
  if (!knownConnections(particle).includes(connection)) {
    splitConnections[key] = [...(splitConnections[key] ?? []), connection]
  }
}

/** The name a split line adds for its connection. */
function lineConnectionLabel(particle: ChartWidgetParticle, connection: string): string {
  if (connection === unattributed) {
    return 'Unattributed'
  }

  const address = workspace.resolveAddress(particle.address)?.toString() ?? null
  return address == null ? connection : connectionLabel(engine, address, connection)
}

/** What one drawn line is keyed by, a split group qualifying its series by connection. */
function lineId(series: ChartWidgetSeries, connection: string | null): string {
  return connection == null ? series.id : `${series.id}|${connection}`
}

/** Every line the chart currently draws, which is what may be written into. */
const drawnIds = $computed(() => {
  const ids = new Set<string>()
  for (const particle of widget.particles) {
    const connections = splitFor(particle)
    for (const series of particle.series) {
      for (const connection of connections.length > 0 ? connections : [null]) {
        ids.add(lineId(series, connection))
      }
    }
  }

  return ids
})

const views = useTimeRangeViews()

/** The store key of the range this chart shows. A settings preview keeps its own so paging it
leaves the workspace's chart where it was. */
const viewId = $computed(() => (preview ? `${widget.id}|preview` : widget.id))

// The range starts from the stored default and is the viewer's own from then on, so it lives
// in a store by widget ID and outlasts the remount a color mode change causes.
watch(
  () => `${viewId}|${widget.after ?? ''}|${widget.timespan ?? ''}`,
  (key) => views.ensure(viewId, key, () => storedRange(widget.after, widget.timespan)),
  { immediate: true },
)

// Set by the watch above before anything reads it.
const view = $computed(() => views.get(viewId)!)

const isLive = $computed(() => view.range.mode === 'live')

const bounds = $computed(() => boundsOf(view.range, time.now.valueOf()))

/** Show `range`, a choice made on the range bar, which a later "Reset Zoom" never undoes. */
function setRange(range: TimeRange) {
  view.range = range
  view.zoomedFrom = null
}

function onZoom(start: number, end: number) {
  const zoomed = fixedRange(start, end)
  if (zoomed != null) {
    view.zoomedFrom ??= view.range
    view.range = zoomed
  }
}

function resetZoom() {
  if (view.zoomedFrom != null) {
    view.range = view.zoomedFrom
    view.zoomedFrom = null
  }
}

/** Add `entries` to the line `id`, keyed by series ID rather than by the name on screen, since two
groups of one type differing only by connection would share a name.

Lines stay in time order, which pruning and drawing rely on and a record arriving late breaks, so
such a batch sorts its line again.
*/
function append(id: string, entries: DataEntry[]) {
  if (entries.length === 0) {
    return
  }

  const line = (plotted[id] ??= [])
  let previous = line.at(-1)?.[0] ?? -Infinity
  let ordered = true
  for (const [at] of entries) {
    ordered &&= at >= previous
    previous = at
  }

  line.push(...entries)
  if (!ordered) {
    line.sort((first, second) => first[0] - second[0])
  }

  foldExtent(entries)
}

/** Draw what `ids` hold, or every line when none are given.

One partial application per batch, carrying only ids and data, so a tick costs one draw however
many lines received records, and none of the option around them is rebuilt. Lines the option no
longer carries are dropped, since a group splitting by connection retires the one it drew for
all of them and writing into a series that is gone is an error.
*/
function draw(ids?: string[]) {
  const series = (ids ?? Object.keys(plotted))
    .filter((id) => drawnIds.has(id))
    .map((id) => ({ id, data: plotted[id] ?? [] }))

  if (series.length > 0) {
    instance?.setOption({ series })
  }
}

const xMin = $computed(() => bounds.start)
const xMax = $computed(() => bounds.end)

const derivedUnit = $(useDerivedChartUnit(() => widget, workspace).unit)

/** The Y axis unit, from the setting or derived from the plotted fields' declared units. */
const unit = $computed(() => widget.unit?.trim() || derivedUnit)

const smoothAnimations = {
  animation: true,
  animationDurationUpdate: 1000,
  animationEasingUpdate: 'linear',
  // This threshold needs to be set, otherwise most charts just will not animate.
  animationThreshold: 200000,
} as const

const animatedTypes: ChartWidgetSeriesType[] = ['line']

function animationFor(type: ChartWidgetSeriesType) {
  return animatedTypes.includes(type) ? smoothAnimations : { animation: false }
}

// The X axis scrolls for the chart rather than for any one series, so one animated series
// carries it.
const isAnimated = $computed(() =>
  widget.particles.some((particle) =>
    particle.series.some((series) => animatedTypes.includes(series.type)),
  ),
)
const animation = $computed(() => (isAnimated ? smoothAnimations : { animation: false }))

const axisOption: Option = $computed(() => {
  return {
    xAxis: {
      name: 'Time',
      type: 'time',
      min: xMin,
      max: xMax,
      // Smoothly scroll the X axis as time progresses.
      ...animation,
    },
    yAxis: {
      name: unit,
      type: 'value',
      axisLabel: {
        formatter: (value: number) => formatNumber(value, widget.decimals),
      },
      scale: true,
      // Shown fits whatever the legend leaves on, which is the extent the axis is handed.
      // All reaches past it to the series switched off, holding the axis still as they go.
      min: (value: { min: number }) => {
        const base =
          widget.fit === 'all-data' ? Math.min(value.min, allExtent?.min ?? value.min) : value.min
        return widget.fromZero ? anchoredAtZero(base, 'min') : base
      },
      max: (value: { max: number }) => {
        const base =
          widget.fit === 'all-data' ? Math.max(value.max, allExtent?.max ?? value.max) : value.max
        return widget.fromZero ? anchoredAtZero(base, 'max') : base
      },
      inverse: widget.flipY,
    },
  }
})

function getSeriesName(series: ChartWidgetSeries, index: number): string {
  if (series.label) {
    return series.label
  }
  if (series.field) {
    return toTitle(series.field)
  }

  return String(index + 1)
}

/** The color each series is drawn in, in the flat order the chart draws them.

Resolved apart from the data, `chartPalette` reading computed styles and the option around it
being rebuilt on every record that arrives. A series carries a color only once one has been
chosen for it, so the rest follow the color mode rather than whichever mode they were added in.
*/
const seriesColors = $computed(() => {
  // The palette is read off the document, so the mode is what says to read it again.
  void preferences.isDarkModeEnabled
  const palette = chartPalette().series

  // A chosen color stands for one line, so a split group takes the palette instead rather than
  // drawing every one of its connections in the same color.
  const colors: Record<string, string> = {}
  let position = 0
  for (const particle of widget.particles) {
    const connections = splitFor(particle)
    for (const series of particle.series) {
      for (const connection of connections.length > 0 ? connections : [null]) {
        const fallback = palette[position % palette.length] ?? palette[0]!
        colors[lineId(series, connection)] =
          connections.length > 0 ? fallback : (series.color ?? fallback)
        position += 1
      }
    }
  }

  return colors
})

const baseAxisOption = $computed(() => axisOption)

/** Everything about the series except what they hold.

The records belong to the chart, which `load` and the arriving stream write into directly. Naming
`data` here would carry a copy taken when this was last built, and the option is applied a frame
later, so each rebuild would put back a list from before the records that arrived in between.
*/
const baseOption: Option = $computed(() => {
  const series = widget.particles.flatMap((particle) => {
    const connections = splitFor(particle)
    return particle.series.flatMap((series, index) =>
      (connections.length > 0 ? connections : [null]).map((connection) => {
        const base = getSeriesName(series, index)
        const name =
          connection == null ? base : `${base} (${lineConnectionLabel(particle, connection)})`
        const color = seriesColors[lineId(series, connection)]
        const result = {
          // The stable ID is what `replaceMerge` matches on, keeping surviving series merged
          // in place rather than recreated.
          id: lineId(series, connection),
          name,
          type: series.type,
          itemStyle: { color },
          lineStyle: { color },
          ...({ progressive: false } as any),
          ...animationFor(series.type),
          showSymbol: false, // Disable showing dots, for performance.
          symbolSize: 3,
          emphasis: {
            scale: false, // Disable showing dot on hover.
          } as any,
          large: true, // Enable large data set optimization.
          largeThreshold: 1,
          // Drawn at the resolution of the axis rather than of the feed, which at a hundred
          // records a second puts thousands of them on the same column of pixels. The shape is
          // kept, peaks included, rather than thinned by taking every nth record.
          sampling: 'lttb',
        }

        return result
      }),
    )
  })

  return {
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter(hovered: TooltipComponentFormatterCallbackParams) {
        const points = Array.isArray(hovered) ? hovered : [hovered]
        const first = points[0]
        if (first == null) {
          return ''
        }

        // Every line plots `[time, value]` entries, which ECharts hands back as each point's value.
        const entryOf = (point: typeof first) => point.value as DataEntry
        const header = utc(entryOf(first)[0]).format('YYYY-MM-DD HH:mm:ss.SSS') + ' UTC'
        const lines = points.map((point) => {
          const read = formatParticleValue(entryOf(point)[1], widget.decimals)
          return html`${trusted(String(point.marker ?? ''))} ${point.seriesName}:
            <strong>${read}${unit ? ' ' + unit : ''}</strong>`
        })
        return html`${header}${lines.map((line: SafeHtml) => html`<br />${line}`)}`.text
      },
    },
    // Counted over the lines drawn rather than the series configured, a group split by
    // connection standing for one series and several lines.
    legend: { show: series.length > 1 },
    series,
    ...baseAxisOption,
  }
})

watch([() => instance, () => baseOption], () => {
  if (instance) {
    requestAnimationFrame(() => {
      if (instance) {
        // Replace merge restarts every series, so it is reserved for the two changes the
        // default merge cannot express, a series leaving and a series changing what it draws
        // as. Merging over either leaves a ghost line or an empty one.
        const previous = getSeries(instance.getOption() ?? {})
        const nextTypes = new Map(getSeries(baseOption).map((series) => [series.id, series.type]))
        const replaced = previous.some((series) => nextTypes.get(series.id) !== series.type)
        instance.setOption(baseOption, {
          withDefaults: true,
          ...(replaced ? { replaceMerge: ['series'] } : {}),
        })

        isInitialized = true
      }
    })
  } else {
    isInitialized = false
  }
})

watch([() => instance, () => axisOption], () => {
  setTimeout(() => {
    if (instance) {
      instance?.setOption(axisOption)
    }
  }, 0)
})

/** The records `particle`'s group holds on `connection` within `window`, which every group of
one load shares so they all cover the same span. A live load leaves the end open. */
async function fetchParticles(
  particle: ChartWidgetParticle,
  connection: string | null,
  window: TimeBounds,
  live: boolean,
) {
  return await engine.particles.getAll({
    address: workspace.resolveAddress(particle.address),
    type: particle.type,
    connection,
    after: utc(window.start).toISOString(),
    // Subsampling buckets a closed range, so a live load closes it at the moment it loads and the
    // stream carries on from there.
    before: utc(live ? Date.now() : window.end).toISOString(),
    // Subsampling buckets by time and keeps one record per bucket, so a query covering several
    // connections would thin them against each other. One query per drawn line keeps each whole.
    subsample: 5000,
    limit: 5000,
  })
}

function collect(
  data: Data,
  particles: Particle[],
  group: ChartWidgetParticle,
  key: string | null,
) {
  for (const current of group.series) {
    const field = current.field
    if (field == null) {
      continue
    }

    for (const particle of particles) {
      const value = plotValue(particle, field)
      if (value !== undefined) {
        const bucket = (data[lineId(current, key)] ??= [])
        bucket.push([utc(particle.timestamp).valueOf(), value])
      }
    }
  }
}

/** Counts load requests, bumped as soon as what the chart shows changes, so a load that answers
after a later request writes nothing, even one that answers while the next waits out its delay. */
let generation = 0

/** Load every group's records for the current range, returning whether this load is still the
latest once it finishes. */
async function load(): Promise<boolean> {
  const loaded = ++generation
  const window = bounds
  const live = isLive
  const isCurrent = () => loaded === generation
  const records = new Set<string>()

  /** Fetch `group`'s records on `connection`, noting each one by the key its arrivals carry. */
  async function fetchGroup(group: ChartWidgetParticle, index: number, connection: string | null) {
    const particles = await fetchParticles(group, connection, window, live)
    for (const particle of particles) {
      records.add(`${index}|${particle.id}`)
    }

    return particles
  }

  // Per connection, the records of a split group's own connections, and with no connection the
  // records naming none, which no query can ask for alone and so come from the unfiltered load.
  async function fetchSplit(
    group: ChartWidgetParticle,
    index: number,
    data: Data,
    unfiltered: Particle[],
  ) {
    const connections = splitFor(group)
    const results = await Promise.all(
      connections
        .filter((connection) => connection !== unattributed)
        .map(
          async (connection) => [connection, await fetchGroup(group, index, connection)] as const,
        ),
    )
    for (const [connection, particles] of results) {
      collect(data, particles, group, connection)
    }

    if (connections.includes(unattributed)) {
      collect(
        data,
        unfiltered.filter((particle) => particle.connection == null),
        group,
        unattributed,
      )
    }
  }

  const loads = await Promise.all(
    widget.particles.map(async (group, index) => {
      const data = {} as Data
      if (instance == null) {
        return data
      }

      const unfiltered = await fetchGroup(group, index, group.connection ?? null)
      if (group.connection == null) {
        for (const particle of unfiltered) {
          discover(group, particle.connection ?? unattributed)
        }
      }

      if (splitFor(group).length > 0) {
        // These records came thinned against each other, so each connection is asked for alone.
        await fetchSplit(group, index, data, unfiltered)
      } else {
        collect(data, unfiltered, group, null)
      }

      return data
    }),
  )

  if (!isCurrent()) {
    return false
  }

  for (const key in plotted) {
    plotted[key] = []
  }

  for (const data of loads) {
    for (const [id, entries] of Object.entries(data)) {
      plotted[id] = [...entries]
    }
  }

  loadedRecords = records
  recomputeExtent()
  draw()
  return true
}

let lastPendingApplied = $shallowRef(time.now)

function applyPending() {
  const lines = new Map<string, DataEntry[]>()
  for (const arrival of pending) {
    if (!loadedRecords.has(arrival.record)) {
      lines.set(arrival.line, [...(lines.get(arrival.line) ?? []), arrival.entry])
    }
  }

  pending = []
  for (const [id, entries] of lines) {
    append(id, entries)
  }

  if (lines.size > 0) {
    draw([...lines.keys()])
  }

  lastPendingApplied = time.now
}

const pendingApplyInterval = duration(0.5, 'seconds')

watch(
  () => time.now,
  () => {
    if (isLoading) {
      return
    }

    if (time.now.diff(lastPendingApplied) >= pendingApplyInterval.asMilliseconds()) {
      applyPending()
    }
  },
)

// Compared as text rather than as a fresh array, which is a new object on every read and so
// reports a change whenever anything touches the widget, reloading a chart that never moved and
// discarding the records waiting to be drawn. A live range is keyed by its span alone, since its
// ends move with every tick.
const rangeKey = $computed(() => {
  const range = view.range
  return range.mode === 'live' ? `live|${range.span}` : `fixed|${range.start}|${range.end}`
})

// A group splitting in two loads each connection's records apart.
const splitKey = $computed(() => JSON.stringify(widget.particles.map(splitFor)))

watch([() => JSON.stringify(widget.particles), () => rangeKey], () => {
  isLoading = true
  generation += 1
})

watch(
  [
    () => instance,
    () => isInitialized,
    debouncedComputed(() => JSON.stringify(widget.particles), 1000),
    debouncedComputed(() => rangeKey, 250),
    () => splitKey,
  ],
  async () => {
    // Nothing to load into yet. The flag starts set, and leaving it that way here would hold off
    // every later batch of records, since applying them waits on the load being finished.
    if (instance == null || !isInitialized) {
      isLoading = false
      return
    }

    isLoading = true
    pending = []
    // `load` takes the next generation, and only the latest load clears the flag, so an earlier
    // one finishing never shows the chart as loaded while a later one is still out.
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

// Replace merge leaves null slots where removed series sat, so the list is filtered.
function getSeries(option: Option) {
  if (option.series == null) {
    return []
  }

  const list = Array.isArray(option.series) ? option.series : [option.series]
  return list.filter((series) => series != null)
}

// Records older than a live range are dropped rather than left to grow without bound, the chart
// being open for as long as the workspace is.
function prune() {
  if (!isLive) {
    return
  }

  const dropped: string[] = []
  for (const name in plotted) {
    const data = plotted[name]!
    let index = 0
    while (index < data.length && data[index]![0] < bounds.start) {
      index++
    }

    if (index > 0) {
      plotted[name] = data.slice(index)
      dropped.push(name)
    }
  }

  if (dropped.length > 0) {
    recomputeExtent()
    draw(dropped)
  }
}

useIntervalFn(prune, () => duration(1, 'minute').asMilliseconds())

client.useStream({
  stream: computed(() =>
    widget.particles.map((particle, i) => ({
      id: String(i),
      path: '/api/particles',
      query: {
        address: workspace.resolveAddress(particle.address),
        type: particle.type,
        connection: particle.connection,
      },
    })),
  ),
  parse: ParticleModel,
  onReceive: (particle: Particle, stream: Stream) => {
    // A fixed range holds what it loaded, so it keeps no backlog of what arrives meanwhile.
    if (instance == null || !isLive) {
      return
    }

    const particleIndex = Number(stream.id)
    const particleDefinition = widget.particles[particleIndex] ?? null
    const at = utc(particle.timestamp).valueOf()
    // A late or replayed record from before the window would never be pruned behind newer ones
    // and could hold the axis extent for the window's whole length.
    if (particleDefinition == null || at < bounds.start) {
      return
    }

    // A record on a connection the group had not seen splits it, which reloads every line.
    const connection = particle.connection ?? unattributed
    if (particleDefinition.connection == null) {
      discover(particleDefinition, connection)
    }

    const key = splitFor(particleDefinition).includes(connection) ? connection : null
    for (const series of particleDefinition.series) {
      if (series.field == null) {
        continue
      }

      const value = plotValue(particle, series.field)
      if (value !== undefined) {
        pending.push({
          record: `${particleIndex}|${particle.id}`,
          line: lineId(series, key),
          entry: [at, value],
        })
      }
    }
  },
})

let isJustLoaded = $ref(false)
watchEffect((cleanup) => {
  if (isLoading) {
    isJustLoaded = false
  } else {
    isJustLoaded = true
    const timeout = setTimeout(() => {
      isJustLoaded = false
    }, 100)
    cleanup(() => {
      clearTimeout(timeout)
    })
  }
})
</script>

<template>
  <div class="flex h-full min-h-25 flex-col">
    <c-time-range class="self-end px-1" :model-value="view.range" @update:model-value="setRange">
      <c-tooltip v-if="view.zoomedFrom != null" text="Reset Zoom">
        <c-button
          aria-label="Reset Zoom"
          color="neutral"
          :icon="icons.zoomReset"
          size="xs"
          square
          variant="ghost"
          @click="resetZoom"
        />
      </c-tooltip>
    </c-time-range>
    <!-- A drag across the plot zooms to its span, and a double click returns to before it. -->
    <div class="relative min-h-0 grow" @dblclick="resetZoom">
      <c-chart
        ref="instance"
        brush-zoom
        class="h-full w-full"
        :class="(isLoading || isJustLoaded) && 'pointer-events-none'"
        height="100%"
        :loading="isLoading"
        @zoom="onZoom"
      />
      <div
        v-if="widget.particles.length === 0"
        class="absolute inset-0 flex items-center justify-center"
      >
        <c-tooltip text="Choose Data">
          <c-button
            aria-label="Choose Data"
            class="rounded-full"
            color="primary"
            :icon="icons.add"
            @click="emit('settingsRequested')"
          />
        </c-tooltip>
      </div>
    </div>
  </div>
</template>

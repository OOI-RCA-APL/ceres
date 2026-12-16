<script lang="ts" setup>
import type { TooltipComponentFormatterCallbackParams } from 'echarts'
import { watch, watchEffect } from 'vue'

import { anchoredAtZero, chartPalette } from '@/chart'
import type { Option } from '@/chart'
import {
  chartAxisIndexes,
  chartAxisName,
  chartSeriesType,
  chartUnitGroups,
  formatChartValue,
} from '@/chart-entries'
import CChart from '@/components/c-chart.vue'
import { useDataSeries } from '@/data-loading'
import { dataSourceName } from '@/data-sources'
import type { DataEntry } from '@/data-sources'
import { html, type SafeHtml, trusted } from '@/html'
import icons from '@/icons'
import { useParticleHistory } from '@/particle-history'
import type { ParticleHistoryEntry, ParticlePoint } from '@/particle-history'
import { useDeclaredUnits } from '@/particle-types'
import { formatParticleValue } from '@/particle-values'
import { usePreferences } from '@/preferences'
import { useTime, utc } from '@/time'
import { boundsOf, fixedRange, storedRange, type TimeRange, useTimeRangeViews } from '@/time-range'
import { useWorkspace } from '@/workspace'
import type { ChartAxis, ChartWidget, ChartWidgetSeriesType } from '@/workspace'

const { widget, preview = false } = defineProps<{
  widget: ChartWidget
  preview?: boolean
}>()

const emit = defineEmits<{
  /** The empty chart's "Choose Data" asks for the settings that choose it. */
  settingsRequested: []
}>()

const time = useTime()
const workspace = useWorkspace()
const preferences = usePreferences()

/** Each entry with its place among the chart's entries, which picks its palette color. */
const entriesById = $computed(
  () => new Map(widget.entries.map((entry, index) => [entry.id, { entry, index }])),
)

const particleEntries = $computed(() =>
  widget.entries.flatMap((entry): ParticleHistoryEntry[] =>
    entry.source.kind === 'particle' ? [{ id: entry.id, source: entry.source }] : [],
  ),
)

const declared = $(useDeclaredUnits(() => widget.entries, workspace).declared)
const unitGroups = $computed(() => chartUnitGroups(widget.entries, declared))
const axisIndexes = $computed(() => chartAxisIndexes(widget.entries, declared))

const axes = $computed((): ChartAxis[] =>
  unitGroups.length > 1 ? [widget.axis, widget.secondAxis] : [widget.axis],
)

let instance = $shallowRef<InstanceType<typeof CChart> | null>(null)
let isInitialized = $ref(false)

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

/** Draw what `ids` hold, or every particle line when none are given.

One partial application per batch, carrying only IDs and data, so a tick costs one draw however
many lines received records, and none of the option around them is rebuilt. Lines the option no
longer carries are dropped, since an entry splitting by connection retires the one line it drew
and writing into a series that is gone is an error.
*/
function draw(ids?: string[]) {
  const series = (ids ?? Object.keys(history.plotted))
    .filter((id) => history.lineIds.value.has(id))
    .map((id) => ({ id, data: history.plotted[id] ?? [] }))

  if (series.length > 0) {
    instance?.setOption({ series })
  }
}

const history = useParticleHistory({
  entries: () => particleEntries,
  range: () => view.range,
  bounds: () => bounds,
  enabled: () => instance != null && isInitialized,
  onDraw: draw,
})

const loaded = useDataSeries({
  entries: () => widget.entries,
  range: () => view.range,
  resolveFilter: workspace.resolveFilterAddress,
  resolveComponent: workspace.resolveComponentAddress,
})

const isLoading = $computed(() => history.isLoading.value || loaded.isLoading.value)

const xMin = $computed(() => bounds.start)
const xMax = $computed(() => bounds.end)

/** Each axis's name, from its setting or derived from what it plots. */
const axisNames = $computed(() =>
  axes.map((axis, index) => axis.unit?.trim() || chartAxisName(unitGroups[index])),
)

/** The extent the loaded values of the entries on axis `index` reach, which "All Data" fits. */
function loadedExtent(index: number): { min: number; max: number } | null {
  let min = Infinity
  let max = -Infinity
  for (const [id, series] of loaded.series.value) {
    if (axisIndexes.get(id) !== index) {
      continue
    }

    for (const point of series.points) {
      min = Math.min(min, point.value)
      max = Math.max(max, point.value)
    }
  }

  const onAxis = new Set(
    particleEntries.flatMap(({ id }) => (axisIndexes.get(id) === index ? [id] : [])),
  )
  const extent = history.extentOf(onAxis)
  if (extent != null) {
    min = Math.min(min, extent.min)
    max = Math.max(max, extent.max)
  }

  return Number.isFinite(min) ? { min, max } : null
}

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
  widget.entries.some((entry) => animatedTypes.includes(chartSeriesType(widget, entry))),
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
    yAxis: axes.map((axis, index) => ({
      name: axisNames[index],
      type: 'value',
      position: index === 0 ? 'left' : 'right',
      axisLabel: {
        formatter: (value: number) => formatChartValue(unitGroups[index], value, axis.decimals),
      },
      // Lines from the second axis would cross the first's, so only the first draws them.
      splitLine: { show: index === 0 },
      scale: true,
      // Shown fits whatever the legend leaves on, which is the extent the axis is handed.
      // All reaches past it to the series switched off, holding the axis still as they go.
      min: (value: { min: number }) => {
        const extent = loadedExtent(index)
        const base =
          widget.fit === 'all-data' ? Math.min(value.min, extent?.min ?? value.min) : value.min
        return axis.fromZero ? anchoredAtZero(base, 'min') : base
      },
      max: (value: { max: number }) => {
        const extent = loadedExtent(index)
        const base =
          widget.fit === 'all-data' ? Math.max(value.max, extent?.max ?? value.max) : value.max
        return axis.fromZero ? anchoredAtZero(base, 'max') : base
      },
      inverse: axis.flipY,
    })),
  }
})

/** The name a line of `entry` takes in the legend and the tooltip. */
function entryName(entry: DataEntry): string {
  return entry.label || dataSourceName(entry.source)
}

/** One line the chart draws, a particle line or an entry's loaded values. `split` marks one
connection's line of an entry that several connections feed. */
type ChartLine = { id: string; entry: DataEntry; name: string; split?: boolean }

const lines = $computed((): ChartLine[] => {
  const particleLines = history.lines.value.flatMap((line) => {
    const found = entriesById.get(line.entry.id)
    if (found == null) {
      return []
    }

    const base = entryName(found.entry)
    const name = line.connectionLabel == null ? base : `${base} (${line.connectionLabel})`
    return [{ id: line.id, entry: found.entry, name, split: line.connection != null }]
  })

  const dataLines = widget.entries.flatMap((entry) =>
    loaded.series.value.has(entry.id) ? [{ id: entry.id, entry, name: entryName(entry) }] : [],
  )

  return [...particleLines, ...dataLines]
})

const linesById = $computed(() => new Map(lines.map((line) => [line.id, line])))

/** The color each line is drawn in, by line ID.

Resolved apart from the data, `chartPalette` reading computed styles and the option around it
being rebuilt on every record that arrives. An entry carries a color only once one has been
chosen for it, so the rest follow the color mode rather than whichever mode they were added in.
*/
const lineColors = $computed(() => {
  // The palette is read off the document, so the mode is what says to read it again.
  void preferences.isDark
  const palette = chartPalette().series

  // A chosen color stands for one line, so a split entry takes the palette instead rather than
  // drawing every one of its connections in the same color.
  const colors: Record<string, string> = {}
  for (const [position, line] of lines.entries()) {
    const fallback = palette[position % palette.length] ?? palette[0]!
    colors[line.id] = (line.split === true ? null : line.entry.color) ?? fallback
  }

  return colors
})

const baseAxisOption = $computed(() => axisOption)

/** Everything about the series except what the particle lines hold.

A particle line's records belong to the particle history, which its loads and the arriving stream
write into directly. Naming `data` here would carry a copy taken when this was last built, and the
option is applied a frame later, so each rebuild would put back a list from before the records
that arrived in between. An entry's loaded values change only with its query, so they are named.
*/
const baseOption: Option = $computed(() => {
  const series = lines.map((line) => {
    const type = chartSeriesType(widget, line.entry)
    const color = lineColors[line.id]
    const values = loaded.series.value.get(line.id)
    return {
      // The stable ID is what `replaceMerge` matches on, keeping surviving series merged in
      // place rather than recreated.
      id: line.id,
      name: line.name,
      type,
      yAxisIndex: Math.min(axisIndexes.get(line.entry.id) ?? 0, axes.length - 1),
      itemStyle: { color },
      lineStyle: { color },
      ...(values == null
        ? {}
        : { data: values.points.map((point): ParticlePoint => [point.start, point.value]) }),
      ...({ progressive: false } as any),
      ...animationFor(type),
      showSymbol: false, // Disable showing dots, for performance.
      symbolSize: 3,
      emphasis: {
        scale: false, // Disable showing dot on hover.
      } as any,
      large: true, // Enable large data set optimization.
      largeThreshold: 1,
      // Drawn at the resolution of the axis rather than of the feed, which at a hundred records
      // a second puts thousands of them on the same column of pixels. The shape is kept, peaks
      // included, rather than thinned by taking every nth record.
      sampling: 'lttb',
    }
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

        // Every line plots `[time, value]` points, which ECharts hands back as each point's value.
        const pointOf = (point: typeof first) => point.value as ParticlePoint
        const header = utc(pointOf(first)[0]).format('YYYY-MM-DD HH:mm:ss.SSS') + ' UTC'
        const rows = points.map((point) => {
          const line = linesById.get(String(point.seriesId ?? ''))
          const index = Math.min(axisIndexes.get(line?.entry.id ?? '') ?? 0, axes.length - 1)
          const group = unitGroups[index]
          const value = pointOf(point)[1]
          const decimals = axes[index]?.decimals ?? 2
          // A particle value reads as it is stored, with the unit its axis names.
          const read =
            group === 'unknown' || group?.startsWith('declared:') || typeof value !== 'number'
              ? `${formatParticleValue(value, decimals)}${axisNames[index] ? ' ' + axisNames[index] : ''}`
              : formatChartValue(group, value, decimals)
          return html`${trusted(String(point.marker ?? ''))} ${point.seriesName}:
            <strong>${read}</strong>`
        })
        return html`${header}${rows.map((row: SafeHtml) => html`<br />${row}`)}`.text
      },
    },
    // Counted over the lines drawn rather than the entries configured, an entry split by
    // connection standing for one entry and several lines.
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

// Replace merge leaves null slots where removed series sat, so the list is filtered.
function getSeries(option: Option) {
  if (option.series == null) {
    return []
  }

  const list = Array.isArray(option.series) ? option.series : [option.series]
  return list.filter((series) => series != null)
}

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
      <c-loading-indicator :loading="isLoading" />
      <div
        v-if="widget.entries.length === 0"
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

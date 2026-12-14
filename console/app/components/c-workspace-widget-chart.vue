<script lang="ts" setup>
import type { TooltipComponentFormatterCallbackParams } from 'echarts'
import { watch, watchEffect } from 'vue'

import { anchoredAtZero, chartPalette } from '@/chart'
import type { Option } from '@/chart'
import CChart from '@/components/c-chart.vue'
import { html, type SafeHtml, trusted } from '@/html'
import icons from '@/icons'
import { useParticleHistory } from '@/particle-history'
import type { ParticleHistoryEntry, ParticlePoint } from '@/particle-history'
import { useDerivedChartUnit } from '@/particle-types'
import { formatParticleValue } from '@/particle-values'
import { usePreferences } from '@/preferences'
import { useTime, utc } from '@/time'
import { boundsOf, fixedRange, storedRange, type TimeRange, useTimeRangeViews } from '@/time-range'
import { formatNumber, toTitle } from '@/utilities'
import { useWorkspace } from '@/workspace'
import type { ChartWidget, ChartWidgetSeries, ChartWidgetSeriesType } from '@/workspace'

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

/** A series of the stored chart as the particle entry it loads, with its place in its group,
which names a series without a label or field. */
type ChartSeriesEntry = { entry: ParticleHistoryEntry; series: ChartWidgetSeries; index: number }

const seriesEntries = $computed((): ChartSeriesEntry[] =>
  widget.particles.flatMap((group) =>
    group.series.map((series, index) => ({
      entry: {
        id: series.id,
        source: {
          kind: 'particle' as const,
          address: group.address,
          type: group.type ?? null,
          field: series.field ?? null,
          connection:
            group.connection == null
              ? { kind: 'all' as const }
              : { kind: 'named' as const, name: group.connection },
        },
      },
      series,
      index,
    })),
  ),
)

const seriesById = $computed(() => new Map(seriesEntries.map((item) => [item.entry.id, item])))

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

/** Draw what `ids` hold, or every line when none are given.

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
  entries: () => seriesEntries.map(({ entry }) => entry),
  range: () => view.range,
  bounds: () => bounds,
  enabled: () => instance != null && isInitialized,
  onDraw: draw,
})

const isLoading = $computed(() => history.isLoading.value)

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
        const extent = history.extent.value
        const base =
          widget.fit === 'all-data' ? Math.min(value.min, extent?.min ?? value.min) : value.min
        return widget.fromZero ? anchoredAtZero(base, 'min') : base
      },
      max: (value: { max: number }) => {
        const extent = history.extent.value
        const base =
          widget.fit === 'all-data' ? Math.max(value.max, extent?.max ?? value.max) : value.max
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
  void preferences.isDark
  const palette = chartPalette().series

  // A chosen color stands for one line, so a split entry takes the palette instead rather than
  // drawing every one of its connections in the same color.
  const colors: Record<string, string> = {}
  for (const [position, line] of history.lines.value.entries()) {
    const fallback = palette[position % palette.length] ?? palette[0]!
    const chosen = line.connection == null ? seriesById.get(line.entry.id)?.series.color : null
    colors[line.id] = chosen ?? fallback
  }

  return colors
})

const baseAxisOption = $computed(() => axisOption)

/** Everything about the series except what they hold.

The records belong to the particle history, which its loads and the arriving stream write into
directly. Naming `data` here would carry a copy taken when this was last built, and the option is
applied a frame later, so each rebuild would put back a list from before the records that arrived
in between.
*/
const baseOption: Option = $computed(() => {
  const series = history.lines.value.flatMap((line) => {
    const item = seriesById.get(line.entry.id)
    if (item == null) {
      return []
    }

    const base = getSeriesName(item.series, item.index)
    const name = line.connectionLabel == null ? base : `${base} (${line.connectionLabel})`
    const color = seriesColors[line.id]
    return [
      {
        // The stable ID is what `replaceMerge` matches on, keeping surviving series merged in
        // place rather than recreated.
        id: line.id,
        name,
        type: item.series.type,
        itemStyle: { color },
        lineStyle: { color },
        ...({ progressive: false } as any),
        ...animationFor(item.series.type),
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
      },
    ]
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
        const lines = points.map((point) => {
          const read = formatParticleValue(pointOf(point)[1], widget.decimals)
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

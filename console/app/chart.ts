import type { EChartsOption } from 'echarts'

export type Option = EChartsOption
export type DataValue = string | number | Date | null | undefined | DataValue[]

/** The theme tokens a chart reads, resolved from the document so they follow color mode. */
export type ChartPalette = {
  text: string
  textMuted: string
  border: string
  borderMuted: string
  gridArea: string
  backgroundElevated: string
  font: string
  series: string[]
}

/** The tokens a series takes its color from, in the order series are drawn. */
const seriesTokens = [
  '--console-series-1',
  '--console-series-2',
  '--console-series-3',
  '--console-series-4',
  '--console-series-5',
  '--console-series-6',
  '--console-series-7',
]

/** One line point: an instant in epoch milliseconds and its value. */
export type TimePoint = [time: number, value: number]

/** `points` with one value per millisecond, the last given for each, in time order.

An axis tooltip lists every point a series has at the hovered instant, so two points that parse
to one millisecond read as two values of one series.
*/
export function oneValuePerInstant(points: Iterable<[time: string, value: number]>): TimePoint[] {
  const values = new Map<number, number>()
  for (const [time, value] of points) {
    values.set(Date.parse(time), value)
  }

  return [...values].sort(([left], [right]) => left - right)
}

/** One end of a value axis, pulled out to include zero.

Which end moves is whichever one the data leaves free, so an all-negative series hangs from a
zero at the top and an all-positive one rises from a zero at the bottom.
*/
export function anchoredAtZero(value: number, edge: 'min' | 'max'): number {
  return edge === 'min' ? Math.min(0, value) : Math.max(0, value)
}

/** The color a series in `index` position takes when nothing has been chosen for it.

Wraps rather than running out, since a chart may carry more series than the theme names colors.
*/
export function defaultSeriesColor(index: number): string {
  const palette = chartPalette().series
  return palette[index % palette.length] ?? '#007dab'
}

/** Resolve the token palette from the document's computed styles.

Charts init with a theme built from these rather than echarts' own light and dark themes, so
they follow the app's color mode exactly. Callers re-read on color mode changes.
*/
export function chartPalette(): ChartPalette {
  const styles = getComputedStyle(document.documentElement)
  const token = (name: string) => styles.getPropertyValue(name).trim()
  const color = (name: string) => resolvedColor(token(name))

  return {
    text: color('--ui-text'),
    textMuted: color('--ui-text-muted'),
    border: color('--ui-border-accented'),
    borderMuted: color('--ui-border'),
    gridArea: color('--console-hover'),
    backgroundElevated: color('--ui-bg-elevated'),
    font: token('--font-sans'),
    // Hex already, and kept so because a series' default seeds a color input.
    series: seriesTokens.map(token).filter((value) => value !== ''),
  }
}

let probe: { element: HTMLElement; context: CanvasRenderingContext2D } | null = null

/** `value`, any CSS color, as `rgba()`.

echarts parses colors itself and knows neither `oklch()` nor `color-mix()`, which the theme's
derived roles resolve to. The browser resolves the color on an element, then one canvas pixel
painted with it gives the channels.
*/
function resolvedColor(value: string): string {
  probe ??= createProbe()

  if (probe == null) {
    return value
  }

  probe.element.style.color = value
  const { context } = probe
  context.clearRect(0, 0, 1, 1)
  context.fillStyle = getComputedStyle(probe.element).color
  context.fillRect(0, 0, 1, 1)
  const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data
  return `rgba(${red}, ${green}, ${blue}, ${((alpha ?? 255) / 255).toFixed(3)})`
}

function createProbe(): typeof probe {
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })

  if (context == null) {
    return null
  }

  const element = document.createElement('span')
  element.hidden = true
  document.body.append(element)
  return { element, context }
}

/** An echarts theme object built from `palette`.

Covers the series colors and the chrome around them: text, axes, split lines, and tooltips.
*/
export function chartTheme(palette: ChartPalette): object {
  const axis = {
    axisLine: { lineStyle: { color: palette.border } },
    axisTick: { lineStyle: { color: palette.border } },
    axisLabel: { color: palette.textMuted },
    nameTextStyle: { color: palette.textMuted },
    splitLine: { lineStyle: { color: palette.borderMuted } },
    splitArea: { areaStyle: { color: ['transparent', palette.gridArea] } },
  }

  return {
    color: palette.series,
    textStyle: { color: palette.textMuted, fontFamily: palette.font },
    title: { textStyle: { color: palette.text } },
    legend: { textStyle: { color: palette.textMuted } },
    categoryAxis: axis,
    valueAxis: axis,
    timeAxis: axis,
    logAxis: axis,
    tooltip: {
      backgroundColor: palette.backgroundElevated,
      borderColor: palette.borderMuted,
      textStyle: { color: palette.text },
    },
  }
}

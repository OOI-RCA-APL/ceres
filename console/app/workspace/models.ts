import { orderBy } from 'lodash-es'
import { v7 } from 'uuid'
import * as z from 'zod'

import { Address, AddressModel, AddressSelector, engineRoot } from '@/api/address'
import { AlertFilterModel } from '@/api/alerts'
import { ProcedureTypeModel } from '@/api/components'
import { LogEntryFilterModel } from '@/api/logs'
import { MessageFilterModel } from '@/api/messages'
import { ParticleFilterModel } from '@/api/particles'
import { DateTimeModel } from '@/api/shared'
import { DataEntriesModel, DataSourceModel } from '@/data-sources'
import type { DataSource } from '@/data-sources'
import { filterQueryModel } from '@/filters/model'
import { statisticsSpanNames } from '@/statistics-span'
import { safeArrayOf } from '@/utilities'

export type BaseWidget = z.infer<typeof BaseWidgetModel>
export const BaseWidgetModel = z.object({
  id: z.string().catch(() => v7()),
  name: z.string(),
  // Fraction of row width out of 120, not pixels.
  width: z.number().catch(() => widgetWidthSubdivisions),
  restricted: z.boolean().catch(false),

  // Whether the widget renders without a card and header around it. Its content is all that
  // shows, and the drag handle appears over it on hover.
  frameless: z.boolean().catch(false),
})

export type MessageDataDisplay = z.infer<typeof MessageDataDisplayModel>
export const MessageDataDisplayModel = z.enum(['default', 'hex', 'binary']).catch('default')

/** The columns a record view leaves out, named as the view's own column definitions name them. */
const HiddenColumnsModel = z
  .string()
  .array()
  .catch(() => [])

export type MessagesWidget = z.infer<typeof MessagesWidgetModel>
export const MessagesWidgetModel = BaseWidgetModel.extend({
  type: z.literal('messages'),
  name: z.string().catch('Messages'),
  filter: MessageFilterModel.catch(() => ({})),
  query: filterQueryModel('messages'),
  hiddenColumns: HiddenColumnsModel,
  dataDisplay: MessageDataDisplayModel,
  commandAddress: AddressModel.nullish(),
  commandConnection: z.string().nullish(),
  commandText: z.string().catch(''),
  commandHistory: z
    .string()
    .array()
    .catch(() => []),
})

export type ParticlesWidget = z.infer<typeof ParticlesWidgetModel>
export const ParticlesWidgetModel = BaseWidgetModel.extend({
  type: z.literal('particles'),
  name: z.string().catch('Particles'),
  filter: ParticleFilterModel.catch(() => ({})),
  query: filterQueryModel('particles'),
  hiddenColumns: HiddenColumnsModel,
  /** Data fields shown as columns of their own beside the data, by path such as `data.depth`. */
  dataColumns: z
    .string()
    .array()
    .catch(() => []),
})

export type AlertsWidget = z.infer<typeof AlertsWidgetModel>
export const AlertsWidgetModel = BaseWidgetModel.extend({
  type: z.literal('alerts'),
  name: z.string().catch('Alerts'),
  filter: AlertFilterModel.catch(() => ({})),
  query: filterQueryModel('alerts'),
  hiddenColumns: HiddenColumnsModel,
})

export type LogsWidget = z.infer<typeof LogsWidgetModel>
export const LogsWidgetModel = BaseWidgetModel.extend({
  type: z.literal('logs'),
  name: z.string().catch('Logs'),
  filter: LogEntryFilterModel.catch(() => ({})),
  query: filterQueryModel('logs'),
  hiddenColumns: HiddenColumnsModel,
})

export type ProceduresWidget = z.infer<typeof ProceduresWidgetModel>
export const ProceduresWidgetModel = BaseWidgetModel.extend({
  type: z.literal('procedures'),
  name: z.string().catch('Procedures'),
  procedureAddress: AddressModel.nullish(),
  /** Narrows the list to actions or to queries, unset for both. */
  procedureType: ProcedureTypeModel.nullish(),
  procedureName: z.string().nullish(),
})

export type ChartWidgetSeriesType = z.infer<typeof ChartWidgetSeriesTypeModel>
/** The shape a series is drawn in, chosen per series so one chart can mix them. */
export const ChartWidgetSeriesTypeModel = z.enum(['line', 'scatter', 'bar'])

export type ChartWidgetFit = z.infer<typeof ChartWidgetFitModel>
/** Which series bound the Y axis, the ones switched on in the legend or every one of them. */
export const ChartWidgetFitModel = z.enum(['shown-data', 'all-data'])

/** The most decimal places a widget reads a value out to, trailing zeros never shown.

Two places by default, enough to separate readings a sensor genuinely distinguishes without
carrying the noise of a float's last digits onto the screen.
*/
export const DecimalsModel = z.number().int().min(0).max(10).catch(2)

export type ChartAxis = z.infer<typeof ChartAxisModel>
/** How one Y axis draws the values of the one unit it plots. */
export const ChartAxisModel = z.object({
  /** Extend the axis to include zero, whatever the plotted extent. */
  fromZero: z.boolean().catch(false),
  decimals: DecimalsModel,
  /** Draw the axis positive-down, the convention for depth-like values. */
  flipY: z.boolean().catch(false),
  /** The text naming the axis, the plotted sources' own unit when unset. It converts nothing. */
  unit: z.string().nullish(),
})

const defaultChartAxis = () => ChartAxisModel.parse({})

/** How a chart draws its entries. */
export type ChartViewOptions = z.infer<typeof ChartViewOptionsModel>
export const ChartViewOptionsModel = z.object({
  fit: ChartWidgetFitModel.catch('shown-data'),
  after: DateTimeModel.nullish(),
  timespan: z
    .union([z.number(), z.string()])
    .nullish()
    .catch(60 * 60),
  /** The shape each entry draws in by entry ID, its source's own shape when unset. */
  seriesTypes: z.record(z.string(), ChartWidgetSeriesTypeModel.catch('line')).catch({}),
  /** The left axis, plotting the first unit the entries name. */
  axis: ChartAxisModel.catch(defaultChartAxis),
  /** The right axis, plotting a second unit where the entries name one. */
  secondAxis: ChartAxisModel.catch(defaultChartAxis),
})

export type TextWeight = z.infer<typeof TextWeightModel>
export const TextWeightModel = z.enum(['slim', 'normal', 'bold'])

/** Bounds coloring a numeric value, warning first and error over it. Each is optional. */
export const ValueThresholdsModel = z.object({
  warningBelow: z.number().nullish().catch(null),
  warningAbove: z.number().nullish().catch(null),
  errorBelow: z.number().nullish().catch(null),
  errorAbove: z.number().nullish().catch(null),
})

/** A trailing window a total or a ratio is read over, as a duration such as `1h` or `30d`. */
const TrailingWindowModel = z.union([z.number(), z.string()]).default('1h').catch('1h')

/** How a meter draws its one value. */
export type MeterViewOptions = z.infer<typeof MeterViewOptionsModel>
export const MeterViewOptionsModel = z.object({
  /** The window a total or a ratio is read over. A gauge shows its latest value instead. */
  over: TrailingWindowModel,
  decimals: DecimalsModel,
  fontSize: z.number().min(1).max(60).nullish(),
  /** Shrinks the value to fit the meter, never past "Font Size". */
  fitText: z.boolean().default(false).catch(false),
  fontWeight: TextWeightModel.default('normal').catch('normal'),
  prefix: z.string().nullish(),
  suffix: z.string().nullish(),
  /** The unit after the value, the field's declared unit when unset. */
  unit: z.string().nullish(),
  ...ValueThresholdsModel.shape,
  /** How old the newest record may grow before the value dims, as a duration such as `5m`. */
  staleAfter: z.union([z.number(), z.string()]).nullish().catch(null),
})

/** A statistic a table shows in a column after "Now". */
export type TableWidgetStatistic = z.infer<typeof TableWidgetStatisticModel>
export const TableWidgetStatisticModel = z.enum(['average', 'minimum', 'maximum', 'total'])

/** What a table shows of its entries. */
export type TableViewOptions = z.infer<typeof TableViewOptionsModel>
export const TableViewOptionsModel = z.object({
  /** The statistics columns after "Now", in the order shown. */
  statistics: safeArrayOf(TableWidgetStatisticModel),
  /** The span the statistics columns cover. */
  span: z.enum(statisticsSpanNames).catch('day'),
  /** The window "Now" reads a total or a ratio over. A gauge's "Now" is its latest value. */
  over: TrailingWindowModel,
  decimals: DecimalsModel,
  /** Each entry's bounds coloring its "Now", by entry ID, since one bound cannot fit rows of
  different units. */
  thresholds: z.record(z.string(), ValueThresholdsModel).catch({}),
})

/** The options of the views a chart, a meter or a table was shown as before, so showing it as one
again restores them. They hold no sources, which the widget's own entries or source carry. */
export type RetainedViews = z.infer<typeof RetainedViewsModel>
export const RetainedViewsModel = z.object({
  chart: ChartViewOptionsModel.optional().catch(undefined),
  meter: MeterViewOptionsModel.optional().catch(undefined),
  table: TableViewOptionsModel.optional().catch(undefined),
})

export type ChartWidget = z.infer<typeof ChartWidgetModel>
export const ChartWidgetModel = BaseWidgetModel.extend({
  type: z.literal('chart'),
  name: z.string().catch('Chart'),
  entries: DataEntriesModel,
  ...ChartViewOptionsModel.shape,
  retained: RetainedViewsModel.optional().catch(undefined),
})

export type MeterWidget = z.infer<typeof MeterWidgetModel>
export const MeterWidgetModel = BaseWidgetModel.extend({
  type: z.literal('meter'),
  name: z.string().catch('Meter'),
  source: DataSourceModel.nullish().catch(null),
  ...MeterViewOptionsModel.shape,
  retained: RetainedViewsModel.optional().catch(undefined),
})

export type TableWidget = z.infer<typeof TableWidgetModel>
export const TableWidgetModel = BaseWidgetModel.extend({
  type: z.literal('table'),
  name: z.string().catch('Table'),
  entries: DataEntriesModel,
  ...TableViewOptionsModel.shape,
  retained: RetainedViewsModel.optional().catch(undefined),
})

export type VideoWidget = z.infer<typeof VideoWidgetModel>
export const VideoWidgetModel = BaseWidgetModel.extend({
  type: z.literal('video'),
  name: z.string().catch('Video'),
  query: z.string().nullish(),
  autoplay: z.boolean().default(true).catch(true),
  startMuted: z.boolean().default(true).catch(true),
  showControls: z.boolean().default(true).catch(true),
  /** Reconnect on its own when the stream drops, keeping the last frame up meanwhile. */
  reconnect: z.boolean().default(true).catch(true),
  /** Plays over one transport only, `auto` trying WebRTC first and falling back to HTTP. */
  transport: z.enum(['auto', 'webrtc', 'http']).default('auto').catch('auto'),
})

export type FilesWidget = z.infer<typeof FilesWidgetModel>
export const FilesWidgetModel = BaseWidgetModel.extend({
  type: z.literal('files'),
  name: z.string().catch('Files'),
  /** The component whose mounts, its descendants' included, the widget lists, in the form
  `resolveWidgetAddress` reads. The engine root lists every mount. */
  component: z.string().nullish(),
  /** The mount the widget opens on, its ID as the engine lists it, or the list of mounts when
  unset. Where each browser goes from there is its own. */
  mount: z.string().nullish(),
  /** The directory under `mount` the widget opens on. */
  path: z.array(z.string()).catch([]),
})

/** A stored control color, in the vocabulary the old console wrote and the engine still holds. */
export type Color = z.infer<typeof ColorModel>
export const ColorModel = z.enum(['primary', 'positive', 'warning', 'negative', 'white', 'black'])

export type ButtonStyling = z.infer<typeof ButtonStylingModel>
export const ButtonStylingModel = z.enum(['flat', 'outlined'])

/** One procedure call offered as a button, and how pressing it behaves. The widget's name is the
button's label. */
export type ButtonWidget = z.infer<typeof ButtonWidgetModel>
export const ButtonWidgetModel = BaseWidgetModel.extend({
  type: z.literal('button'),

  // Empty, so the button labels itself from its action until it is named.
  name: z.string().catch(''),

  address: AddressModel.nullish(),
  action: z.string().nullish(),
  arguments: z.record(z.string(), z.any()).catch(() => ({})),
  color: ColorModel.catch('primary'),
  styling: ButtonStylingModel.nullish().catch(undefined),
  tooltip: z.string().nullish().catch(undefined),

  // Locked, pressing the button runs it with its stored arguments. Unlocked, pressing asks for
  // the action's arguments first, which is one more look before anything runs, so a fresh
  // button starts unlocked.
  locked: z.boolean().catch(false),

  /** Whether running the action asks first. On by default because a workspace button is easy
  to press by accident. */
  confirm: z.boolean().catch(true),
})

/** How a page lays out its widgets: as rows of shares, or wrapping side by side at their own
sizes, which only widgets sized by their contents can do. */
export type LayoutArrange = z.infer<typeof LayoutArrangeModel>
export const LayoutArrangeModel = z.enum(['rows', 'flex'])

/** The choices for `LayoutArrange`, in the words a settings select shows them in. */
export const layoutArrangeOptions: { label: string; value: LayoutArrange }[] = [
  { label: 'Rows', value: 'rows' },
  { label: 'Flex', value: 'flex' },
]

/** A named layout, as held by a carousel slide, a tab or a section.

Written out rather than inferred because the types are mutually recursive.
*/
export type WidgetPage = {
  id: string
  name: string
  arrange: LayoutArrange

  /** A flex page holds its widgets in one row, so an older console reading the page sees them
  side by side and keeps them. */
  layout: WidgetRow[]
}

export const WidgetPageModel = z.object({
  id: z.string().catch(() => v7()),
  name: z.string().catch(''),
  arrange: LayoutArrangeModel.catch('rows'),
  get layout() {
    return safeArrayOf(WidgetRowModel)
  },
}) as unknown as z.ZodType<WidgetPage>

/** What a carousel calls its pages. */
export type CarouselSlide = WidgetPage

/** How a layout distributes height its rows have not claimed.

`last` gives it to the final row, `first` to the leading one, `even` shares it out, and `none`
leaves the rows at their dragged heights.
*/
export type LayoutExpand = z.infer<typeof LayoutExpandModel>
export const LayoutExpandModel = z.enum(['last', 'first', 'even', 'none'])

/** The choices for `LayoutExpand`, in the words a settings select shows them in. */
export const layoutExpandOptions: { label: string; value: LayoutExpand }[] = [
  { label: 'Last Widget Row', value: 'last' },
  { label: 'First Widget Row', value: 'first' },
  { label: 'All Widget Rows', value: 'even' },
  { label: "Don't Fill", value: 'none' },
]

export type CarouselWidget = BaseWidget & {
  type: 'carousel'
  slides: WidgetPage[]

  /** How long each slide is shown, in seconds. */
  interval: number

  /** Whether it advances by itself instead of being stepped through by hand. */
  autoplay: boolean

  /** What the slides do with the height left over once their rows have taken theirs. */
  expand: LayoutExpand

  /** Whether rows may also be squeezed below their own heights to fit the slide. */
  shrink: boolean
}

export const CarouselWidgetModel = BaseWidgetModel.extend({
  type: z.literal('carousel'),
  name: z.string().catch('Carousel'),
  slides: safeArrayOf(WidgetPageModel),
  interval: z.number().min(1).max(3600).catch(15),
  // Off by default so a freshly added carousel does not start moving before it is set up.
  autoplay: z.boolean().catch(false),
  // The bottom of a slide is where empty space shows so the bottom row is given it.
  expand: LayoutExpandModel.catch('last'),
  // Off by default, squeezing rows below their dragged heights is opt-in.
  shrink: z.boolean().catch(false),
})

/** Pages shown one at a time, reached by name rather than in turn. */
export type TabsWidget = BaseWidget & {
  type: 'tabs'
  tabs: WidgetPage[]
  fill: boolean

  /** What the tabs do with the height left over once their rows have taken theirs. */
  expand: LayoutExpand

  /** Whether rows may also be squeezed below their own heights to fit the tab. */
  shrink: boolean
}

export const TabsWidgetModel = BaseWidgetModel.extend({
  type: z.literal('tabs'),
  name: z.string().catch('Tabs'),
  tabs: safeArrayOf(WidgetPageModel),

  // Whether the tabs share the strip's width evenly rather than each taking only the room its
  // own name needs.
  fill: z.boolean().catch(false),
  // The bottom of a tab is where empty space shows so the bottom row is given it.
  expand: LayoutExpandModel.catch('last'),
  // Off by default, squeezing rows below their dragged heights is opt-in.
  shrink: z.boolean().catch(false),
})

/** One layout under the widget's own header, marking off a part of the workspace that can be
told apart from the rest and collapsed. */
export type SectionWidget = BaseWidget & {
  type: 'section'

  /** Always exactly one page. Held as a list so everything that walks pages, here and on the
  server, reads a section the way it reads slides and tabs. */
  pages: WidgetPage[]

  /** What the layout does with the height left over once its rows have taken theirs. */
  expand: LayoutExpand

  /** Whether rows may also be squeezed below their own heights to fit the section. */
  shrink: boolean
}

export const SectionWidgetModel = BaseWidgetModel.extend({
  type: z.literal('section'),
  name: z.string().catch('Section'),
  pages: safeArrayOf(WidgetPageModel),
  // The bottom of a section is where empty space shows so the bottom row is given it.
  expand: LayoutExpandModel.catch('last'),
  // Off by default, squeezing rows below their dragged heights is opt-in.
  shrink: z.boolean().catch(false),
})

export type Widget =
  | MessagesWidget
  | ParticlesWidget
  | AlertsWidget
  | LogsWidget
  | ProceduresWidget
  | ChartWidget
  | MeterWidget
  | TableWidget
  | VideoWidget
  | FilesWidget
  | ButtonWidget
  | CarouselWidget
  | TabsWidget
  | SectionWidget

export type WidgetType = Widget['type']

/** A widget holding layouts of its own on pages. */
export type PagesWidget = CarouselWidget | TabsWidget | SectionWidget

export type PagesWidgetType = PagesWidget['type']

export function isPagesWidget(widget: Widget): widget is PagesWidget {
  return widget.type === 'carousel' || widget.type === 'tabs' || widget.type === 'section'
}

/** A widget of a kind this console has no model for.

Its fields ride along unparsed so the next save does not delete a widget another console
version stored, and this console draws a placeholder for it.
*/
export const UnknownWidgetModel = z.looseObject({
  ...BaseWidgetModel.shape,
  type: z.string(),
  name: z.string().catch(''),
})

/** The stored model for each widget kind, which is where its field defaults live. */
export const widgetModels = {
  messages: MessagesWidgetModel,
  particles: ParticlesWidgetModel,
  alerts: AlertsWidgetModel,
  logs: LogsWidgetModel,
  procedures: ProceduresWidgetModel,
  chart: ChartWidgetModel,
  meter: MeterWidgetModel,
  table: TableWidgetModel,
  video: VideoWidgetModel,
  files: FilesWidgetModel,
  button: ButtonWidgetModel,
  carousel: CarouselWidgetModel,
  tabs: TabsWidgetModel,
  section: SectionWidgetModel,
} as const

/** Kinds that were renamed without changing shape, rewritten on the stored data before its
model parses. */
const renamedWidgetTypes: Record<string, WidgetType> = {
  value: 'meter',
}

type RawWidget = Record<string, unknown>

/** One stored button action, from a `controls` widget's `buttons`, as a button widget. */
function buttonFromAction(action: unknown): unknown {
  if (typeof action !== 'object' || action == null) {
    return action
  }

  const { label, ...rest } = action as RawWidget
  return { ...rest, type: 'button', name: label ?? '' }
}

/** A stored `controls` widget as the section of buttons that replaces it, keeping its ID, name,
width and frame. The page and row IDs derive from the widget's so every parse of the same stored
widget compares equal. */
function sectionFromControls(stored: RawWidget): RawWidget {
  const { buttons, type: _type, name, ...rest } = stored
  const id = typeof stored.id === 'string' ? stored.id : v7()

  return {
    ...rest,
    id,
    type: 'section',
    name: name ?? 'Controls',
    expand: 'none',
    pages: [
      {
        id: `${id}-buttons`,
        arrange: 'flex',
        layout: [
          {
            id: `${id}-row`,
            height: 'auto',
            widgets: Array.isArray(buttons) ? buttons.map(buttonFromAction) : [],
          },
        ],
      },
    ],
  }
}

/** A legacy connection field as a selection, unset meaning every connection. */
function connectionFromLegacy(connection: unknown) {
  return typeof connection === 'string' && connection !== ''
    ? { kind: 'named', name: connection }
    : { kind: 'all' }
}

const isRawWidget = (value: unknown): value is RawWidget =>
  typeof value === 'object' && value != null

/** A chart stored with particle groups, made one entry per series in order and its one Y axis made
the left axis.

Each entry keeps its series' ID, label, color and shape. A series without an ID takes one derived
from the widget's ID and its place, so every read of the same stored chart yields the same
entries. Every legacy series plots a particle field, so the chart has one unit group and needs no
second axis.
*/
function chartFromLegacy(stored: RawWidget): RawWidget {
  const { particles, fromZero, decimals, flipY, unit, ...rest } = stored
  const widget = typeof stored.id === 'string' ? stored.id : ''
  const groups = Array.isArray(particles) ? particles.filter(isRawWidget) : []
  const lines = groups.flatMap((group, groupIndex) => {
    const series = Array.isArray(group.series) ? group.series.filter(isRawWidget) : []
    return series.map((line, lineIndex) => ({
      group,
      line,
      id: typeof line.id === 'string' ? line.id : `${widget}-${groupIndex}-${lineIndex}`,
    }))
  })

  return {
    ...rest,
    entries: lines.map(({ group, line, id }) => ({
      id,
      source: {
        kind: 'particle',
        address: group.address ?? null,
        type: group.type ?? null,
        field: line.field ?? null,
        connection: connectionFromLegacy(group.connection),
      },
      label: line.label ?? null,
      color: line.color ?? null,
    })),
    seriesTypes: Object.fromEntries(
      lines.flatMap(({ line, id }) => (line.type == null ? [] : [[id, line.type]])),
    ),
    axis: { fromZero, decimals, flipY, unit },
  }
}

/** A meter stored with particle fields, made the particle source they name. A meter naming none is
left unconfigured. */
function meterFromLegacy(stored: RawWidget): RawWidget {
  const { particleAddress, particleType, particleField, particleConnection, ...rest } = stored
  const named = [particleAddress, particleType, particleField].some((part) => part != null)

  return {
    ...rest,
    source: named
      ? {
          kind: 'particle',
          address: particleAddress ?? null,
          type: particleType ?? null,
          field: particleField ?? null,
          connection: connectionFromLegacy(particleConnection),
        }
      : null,
  }
}

/** A stored widget in its current kind. A `controls` widget, or a `button` holding a `buttons`
list, becomes a flex section of button widgets. A `button` with inline action fields is a button
widget, its `label` becoming its name. A chart or a meter naming particles directly reads them as
data sources. */
function migratedRawWidget(stored: unknown): unknown {
  if (typeof stored !== 'object' || stored == null) {
    return stored
  }

  const raw = stored as RawWidget
  const holdsButtons = Array.isArray(raw.buttons) && raw.buttons.length > 0
  if (raw.type === 'controls' || (raw.type === 'button' && holdsButtons)) {
    return sectionFromControls(raw)
  }

  if (raw.type === 'button' && 'label' in raw) {
    const { label, buttons: _buttons, ...rest } = raw
    return { ...rest, name: label ?? '' }
  }

  // Renamed first, so a kind stored under an older name converts as the kind it is now.
  const renamed = renamedWidgetTypes[typeof raw.type === 'string' ? raw.type : '']
  const current = renamed == null ? raw : { ...raw, type: renamed }

  if (current.type === 'chart' && !('entries' in current)) {
    return chartFromLegacy(current)
  }

  if (current.type === 'meter' && !('source' in current)) {
    return meterFromLegacy(current)
  }

  return renamed == null ? stored : current
}

export const WidgetModel = z.preprocess(
  migratedRawWidget,
  z
    .discriminatedUnion('type', [
      MessagesWidgetModel,
      ParticlesWidgetModel,
      AlertsWidgetModel,
      LogsWidgetModel,
      ProceduresWidgetModel,
      ChartWidgetModel,
      MeterWidgetModel,
      TableWidgetModel,
      VideoWidgetModel,
      FilesWidgetModel,
      ButtonWidgetModel,
      CarouselWidgetModel,
      TabsWidgetModel,
      SectionWidgetModel,
    ])
    .or(UnknownWidgetModel),
) as unknown as z.ZodType<Widget>

export const widgetWidthSubdivisions = 120

/** Scale `widths` to fill a row, keeping their proportions.

A width at or below zero poisons the proportions so a row holding one is dealt out evenly
instead.
*/
export function filledWidths(widths: number[]): number[] {
  if (widths.length === 0) {
    return []
  }

  const usable = widths.every((width) => width > 0)
  const basis = usable ? widths : widths.map(() => 1)
  const basisTotal = usable ? widths.reduce((sum, current) => sum + current, 0) : widths.length
  const scaled = basis.map((width) => Math.round((width * widgetWidthSubdivisions) / basisTotal))

  // Rounding drift lands on the last width so the row still adds up exactly.
  const drift = widgetWidthSubdivisions - scaled.reduce((sum, current) => sum + current, 0)
  scaled[scaled.length - 1] = (scaled[scaled.length - 1] ?? 0) + drift

  return scaled
}

/** Written out rather than inferred for the same reason as `WidgetPage`, the types are
mutually recursive. */
/** A row's height in pixels, or `'auto'` for the height of what it holds. An older console reads
`'auto'` as the default fixed height, so no migration is needed. */
export type WidgetRowHeight = number | 'auto'

export type WidgetRow = {
  id: string
  height: WidgetRowHeight
  collapsed: boolean
  widgets: Widget[]
}

export const WidgetRowModel = z.object({
  id: z.string().catch(() => v7()),
  height: z.union([z.number(), z.literal('auto')]).catch(250),
  collapsed: z.boolean().catch(false),
  widgets: safeArrayOf(WidgetModel),
}) as unknown as z.ZodType<WidgetRow>

/** The pages a widget holds, or none.

Everything that walks a workspace's layouts goes through here so a new pages-holding widget kind
only needs to be named here.
*/
export function pagesOf(widget: Widget): WidgetPage[] {
  switch (widget.type) {
    case 'carousel':
      return widget.slides
    case 'tabs':
      return widget.tabs
    case 'section':
      return widget.pages
    default:
      return []
  }
}

/** A copy of `widget` holding `pages` in place of the ones it held.

A section folds several pages into its one.
*/
export function withPages(widget: Widget, pages: WidgetPage[]): Widget {
  switch (widget.type) {
    case 'carousel':
      return { ...widget, slides: pages }
    case 'tabs':
      return { ...widget, tabs: pages }
    case 'section':
      return { ...widget, pages: [foldedPage(pages)] }
    default:
      return widget
  }
}

/** One page holding every row of `pages`, in order.

It keeps the first page's ID so the layout it names carries on as the folded one. With no pages it
is a fresh empty page. Flex pages fold into a flex page only when every page is flex, holding all
their widgets in its one row. A mix folds into rows, each flex page becoming one row.
*/
export function foldedPage(pages: WidgetPage[]): WidgetPage {
  const first = pages[0]
  if (first == null) {
    return emptyPage()
  }

  const rows = pages.flatMap((page) => page.layout)
  const flex = pages.every((page) => page.arrange === 'flex')
  const opening = rows[0]

  return {
    id: first.id,
    name: '',
    arrange: flex ? 'flex' : 'rows',
    layout:
      flex && opening != null
        ? [{ ...opening, widgets: rows.flatMap((row) => row.widgets) }]
        : rows,
  }
}

/** Return `widget` with at least one page when it is a kind that holds pages, all the way down. */
function upgradedWidget(widget: Widget): Widget {
  const pages = pagesOf(widget).map((page) => ({
    ...page,
    layout: upgradedRows(page.layout, page.arrange),
  }))

  // A widget that holds pages always holds at least one since one with no pages has no layout to
  // drag or paste widgets into. A section's are folded into exactly one by `withPages`.
  return withPages(widget, pages.length === 0 && isPagesWidget(widget) ? [emptyPage()] : pages)
}

/** A fresh page with nothing on it. */
export function emptyPage(arrange: LayoutArrange = 'rows'): WidgetPage {
  return { id: v7(), name: '', arrange, layout: [] }
}

/** `rows` with every widget upgraded, empty rows dropped and, in a rows layout, each row's widths
filling `widgetWidthSubdivisions`. A stored width can be broken, negative or drifted off the span,
and it is mended here while parsing because a fix made once the workspace shows would be saved as a
draft. A flex layout's widgets size themselves, so their widths stay as stored. */
function upgradedRows(rows: WidgetRow[], arrange: LayoutArrange = 'rows'): WidgetRow[] {
  return rows.flatMap((row) => {
    const widgets = row.widgets.map(upgradedWidget)
    if (widgets.length === 0) {
      return []
    }

    const widths = widgets.map((widget) => widget.width)
    const total = widths.reduce((sum, current) => sum + current, 0)
    if (
      arrange === 'flex' ||
      (total === widgetWidthSubdivisions && widths.every((width) => width > 0))
    ) {
      return [{ ...row, widgets }]
    }

    const filled = filledWidths(widths)
    return [
      {
        ...row,
        widgets: widgets.map((widget, index) => ({
          ...widget,
          width: filled[index] ?? widget.width,
        })),
      },
    ]
  })
}

/** Widgets on the system clipboard, keeping their row structure.

The `ceres` marker tells a widget paste apart from any other text.
*/
export type WidgetClipboard = z.infer<typeof WidgetClipboardModel>
export const WidgetClipboardModel = z.object({
  ceres: z.literal('widgets'),
  // Upgraded on the way in because a copy can carry a legacy widget shape.
  rows: safeArrayOf(WidgetRowModel).transform((rows) => upgradedRows(rows)),
})

export type WorkspaceMeta = z.infer<typeof WorkspaceMetaModel>

/** Presentation state the console keeps alongside a workspace's contents.

The engine stores this without interpreting it so nothing here may affect how a workspace
behaves, only how the console chooses to display it.
*/
export const WorkspaceMetaModel = z.object({
  // Position among the workspaces scoped to the same component, ascending. Workspaces without
  // one sort last, which is where a newly created workspace belongs.
  order: z.number().nullish().catch(undefined),
})

export type WorkspaceDataInput = z.input<typeof WorkspaceDataModel>
export type WorkspaceData = z.infer<typeof WorkspaceDataModel>
export const WorkspaceDataModel = z.object({
  layout: (WidgetRowModel as z.ZodType<WidgetRow>)
    .array()
    .catch(() => [])
    .transform((rows) => upgradedRows(rows)),
  meta: WorkspaceMetaModel.catch(() => ({ order: undefined })),
})

/** Whether a caller may rename, delete, or otherwise write this workspace.

A private workspace belongs to its owner alone so they may write it whatever their access on the
placement. A shared one follows the placement.
*/
export function isWorkspaceWritable(
  workspace: Workspace,
  userId: string | null | undefined,
  canManagePlacement: boolean,
): boolean {
  if (workspace.owner_id != null) {
    return workspace.owner_id === userId
  }

  return canManagePlacement
}

/** Sort workspaces into the shared standard order.

Position is carried in each workspace's own data, and those without one sort last, which is where a
newly created workspace belongs. Ties fall back to the ID, which is creation order, so renaming a
workspace never moves it.
*/
export function inStandardOrder(workspaces: Workspace[]): Workspace[] {
  return orderBy(workspaces, [
    (workspace) => workspace.data.meta.order ?? Number.MAX_SAFE_INTEGER,
    (workspace) => workspace.id,
  ])
}

/** Return a workspace's data without `meta`.

`meta` is rewritten by any manager reordering a strip so including it in edit comparisons would
mark every workspace in the strip as edited.
*/
export function withoutMeta(data: WorkspaceData): Omit<WorkspaceData, 'meta'> {
  // Content is named rather than spread so adding a field to a workspace's data fails to compile
  // here until it is decided whether that field is content or presentation.
  const { layout } = data
  return { layout }
}

/** Workspace data comparable across parses, with presentation `meta` removed.

Use for any comparison that should treat two parses of the same content as equal: the `edited`
check, edit reconciliation, and the tab strip's unsaved-edit indicator. Parsing is deterministic,
a legacy chart's series reading under IDs derived from its own, so content alone decides.
*/
export function comparableWorkspaceData(data: WorkspaceData): Omit<WorkspaceData, 'meta'> {
  return withoutMeta(data)
}

export type Workspace = z.infer<typeof WorkspaceModel>

/** What a workspace write accepts. Declared with every caught field optional, because zod 4's
input type keeps `.catch()` fields required. */
export type WorkspaceInput = Partial<z.input<typeof WorkspaceModel>> & { name: string }

export const WorkspaceModel = z.object({
  id: z.string().catch(() => v7()),
  name: z.string(),
  scope: AddressModel.catch(() => Address.parse(engineRoot)),
  owner_id: z.string().nullish().catch(null),
  show_when_logged_out: z.boolean().catch(false),
  global_dashboard: z.boolean().catch(false),
  data: WorkspaceDataModel.catch(() => WorkspaceDataModel.parse({})),
})

export type WorkspaceEdit = z.infer<typeof WorkspaceEditModel>
export const WorkspaceEditModel = z.object({
  user_id: z.string(),
  workspace_id: z.string(),
  data: WorkspaceDataModel,
})

/** The absolute address a widget's component field names in a workspace placed at `scope`.

An unset or empty field names the workspace's own component, wherever the workspace is, and
nothing in a workspace at the engine root.
*/
export function resolveWidgetAddress(
  value: string | AddressSelector | null | undefined,
  scope: Address | null,
): AddressSelector | null {
  if (value == null || value.toString() === '') {
    return scope != null && !scope.isEngine ? AddressSelector.parse(scope.toString()) : null
  }

  return AddressSelector.parse(value).asAbsolute(scope)
}

/** The address whose mounts a files widget lists, or null for every mount. */
export function filesWidgetRoot(
  value: string | null | undefined,
  scope: Address | null,
): string | null {
  const resolved = resolveWidgetAddress(value, scope)?.toString() ?? null
  return resolved === engineRoot ? null : resolved
}

/** The one component a widget is pointed at, or null when it is pointed at none.

A widget pointed at several components returns none since the shortcut is for a view of
one thing.
*/
export function widgetTargetSelector(widget: Widget) {
  if (widget.restricted) {
    return null
  }

  switch (widget.type) {
    case 'procedures':
      return widget.procedureAddress ?? null
    case 'meter':
      return widget.source?.kind === 'particle' ? (widget.source.address ?? null) : null
    default:
      return null
  }
}

// A value that changes whenever any of a widget's address-bearing fields change. Used to clear a
// restricted stub's lock placeholder when the user repoints it.
export function widgetTargetSignature(widget: Widget): string {
  const values: unknown[] = []

  if ('address' in widget) {
    values.push(widget.address)
  }
  if ('commandAddress' in widget) {
    values.push(widget.commandAddress)
  }
  if ('procedureAddress' in widget) {
    values.push(widget.procedureAddress)
  }
  if ('query' in widget) {
    values.push(widget.query)
  }
  if ('filter' in widget) {
    // Guarded since an unknown kind can carry a `filter` of any shape at all.
    values.push((widget.filter as { address?: unknown } | null)?.address)
  }
  if ('source' in widget) {
    values.push(sourceTarget(widget.source))
  }
  if ('entries' in widget) {
    values.push(widget.entries.map((entry) => sourceTarget(entry.source)))
  }

  return JSON.stringify(values.map((value) => value?.toString() ?? null))
}

/** What a source points at, for `widgetTargetSignature`. */
function sourceTarget(source: DataSource | null | undefined): unknown {
  switch (source?.kind) {
    case 'particle':
    case 'component':
      return source.address?.toString() ?? null
    case 'records':
      return JSON.stringify([source.filter.address?.toString() ?? null, source.query])
    default:
      return null
  }
}

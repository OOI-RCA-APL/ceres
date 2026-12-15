<script lang="ts" setup>
import { useResizeObserver } from '@vueuse/core'
import { onMounted } from 'vue'

import icons from '@/icons'
import { roundTo } from '@/utilities'
import { useWidgetDrop } from '@/widget-drop'
import {
  type LayoutArrange,
  type LayoutExpand,
  resolveWidgetWidths,
  useWorkspace,
  type Widget,
  widgetMinHeight,
  type WidgetRow,
  widgetWidthSubdivisions,
} from '@/workspace'

const {
  layout,
  layoutId,
  arrange = 'rows',
  expand = 'none',
  shrink = false,
  host,
} = defineProps<{
  /** The rows this editor arranges. Written in place so it is the layout itself. */
  layout: WidgetRow[]

  /** The ID a drag targets this layout by. */
  layoutId: string

  /** How the widgets are laid out. A flex layout wraps its one row at the widgets' own sizes. */
  arrange?: LayoutArrange

  /** What to do with height the layout has been given and its rows have not claimed.

  The default suits the workspace's own layout, which is as tall as its contents and has none
  left over.
  */
  expand?: LayoutExpand

  /** Whether rows may be squeezed below their own heights so that everything fits without
  scrolling. Only meaningful where the layout has a height of its own to fit into. */
  shrink?: boolean

  /** The row this whole layout is drawn inside, where there is one.

  A filling row's own height is not what renders so a vertical drag resizes this instead.
  */
  host?: WidgetRow
}>()

const workspace = useWorkspace()
const drop = useWidgetDrop()

const element = $ref<HTMLDivElement | null>(null)

// Read only at the moment a widget is sized, and kept out of the render so a layout whose width
// changes, as it does on every frame of a drawer resize, does not re-render its rows. A re-render
// runs each row group's move check, which forces style and layout across the whole page.
let layoutWidth: number | null = null
let hasWidth = $ref(false)

// A mounted layout is a drag target. A carousel slide not being shown never registers.
drop.register({
  id: layoutId,
  rows: () => layout,
  arrange: () => arrange,
  element: () => element,
})

useResizeObserver($$(element), (resizes) => {
  for (const resize of resizes) {
    // With no room yet, report nothing rather than zero, which would pin every widget to
    // nothing until the next measurement.
    const width = resize.contentRect.width
    layoutWidth = width > 0 ? width : null
    hasWidth = layoutWidth != null
  }
})

/** The rows a drop in progress would leave this layout with, or null when it leaves it alone. */
const planned = $computed(() => drop.plan?.layouts[layoutId] ?? null)

// While a widget is in hand, the layout on screen is the one letting go would produce, putting
// the drop target where the widget will be.
const rows = $computed<WidgetRow[]>(() => {
  const plan = planned
  if (plan == null) {
    return layout
  }

  // Read from every layout since a widget arriving from another one is not in this one yet,
  // and from the drag itself since an insertion drag's widgets are in no layout at all.
  const widgets = new Map(
    workspace.layouts
      .flatMap((current) => current.rows)
      .flatMap((row) => row.widgets)
      .concat(workspace.drag?.widgets ?? [])
      .concat(drop.plan?.created ?? [])
      .map((widget) => [widget.id, widget]),
  )
  const current = new Map(layout.map((row) => [row.id, row]))

  return plan.map((row) => {
    const contents = row.widgets.map((id) => widgets.get(id)).filter((widget) => widget != null)

    // Rows the move leaves alone keep the identity they already had so the widgets inside them
    // are not handed a fresh container on every pointer move.
    const unchanged = current.get(row.id) ?? null
    if (
      unchanged != null &&
      unchanged.height === row.height &&
      unchanged.collapsed === row.collapsed &&
      unchanged.widgets.length === contents.length &&
      unchanged.widgets.every((widget, index) => widget === contents[index])
    ) {
      return unchanged
    }

    return { id: row.id, height: row.height, collapsed: row.collapsed, widgets: contents }
  })
})

// The widget whose edge is being dragged. Every widget in that row shows its share while the
// drag lasts.
let resizing = $ref<Widget | null>(null)

/** The row whose bottom edge is being dragged, which shows its height while the drag lasts. */
let resizingRow = $ref<WidgetRow | null>(null)

// Rows and widgets sized along with the one being dragged, since it is picked out with them. Each
// changes by the same amount from the size it had when the drag began.
let rowCompanions: { row: WidgetRow; start: number }[] = []
let rowStart = 0
let widthCompanions: { row: WidgetRow; widget: Widget; index: number; start: number }[] = []
let widthStart = 0

/** Sizes drawn under the pointer while an edge moves, unsnapped so the resize follows the hand.
The model holds the snapped sizes, and the drawn ones ease onto them when the pointer rests or
lets go. */
let pointerWidths = $ref<Record<string, number> | null>(null)
let pointerRowHeight = $ref<{ id: string; height: number } | null>(null)

/** The row easing onto its snapped sizes, the length of `--settle`. */
let snappingRow = $ref<string | null>(null)
const snapDuration = 240
let snapTimer: ReturnType<typeof setTimeout> | null = null

function snap(row: WidgetRow) {
  pointerWidths = null
  pointerRowHeight = null
  snappingRow = row.id
  if (snapTimer != null) {
    clearTimeout(snapTimer)
  }

  snapTimer = setTimeout(() => {
    snapTimer = null
    snappingRow = null
  }, snapDuration)
}

onUnmounted(() => {
  if (snapTimer != null) {
    clearTimeout(snapTimer)
  }
})

/** The height `row` stands at on screen, wherever in the workspace it is. */
function renderedRowHeight(row: WidgetRow) {
  return document.querySelector<HTMLElement>(`[data-row="${row.id}"]`)?.offsetHeight ?? 0
}

function onRowDragging(row: WidgetRow, dragging: boolean) {
  resizingRow = dragging ? row : null
  rowCompanions = []
  if (!dragging || !row.widgets.some((widget) => workspace.isSelected(widget.id))) {
    return
  }

  rowStart = row.height === 'auto' ? measureRow(row) : row.height
  rowCompanions = workspace
    .selectedRows()
    .filter((other) => other.id !== row.id && !other.collapsed)
    .map((other) => ({
      row: other,
      start: other.height === 'auto' ? renderedRowHeight(other) : other.height,
    }))
}

function onWidthDragging(widget: Widget, dragging: boolean) {
  resizing = dragging ? widget : null
  widthCompanions = []
  if (!dragging || !workspace.isSelected(widget.id)) {
    return
  }

  widthStart = widget.width
  widthCompanions = workspace
    .selectedRows()
    .filter((row) => !row.widgets.some((other) => other.id === widget.id))
    .flatMap((row) =>
      row.widgets.flatMap((other, index) =>
        workspace.isSelected(other.id) ? [{ row, widget: other, index, start: other.width }] : [],
      ),
    )
}

/** Carry the change the dragged widget's width just took to the widgets picked out with it. */
function resizeWidthCompanions(widget: Widget) {
  const change = widget.width - widthStart
  for (const companion of widthCompanions) {
    companion.widget.width = companion.start + change
    resolveWidgetWidths(companion.row.widgets, companion.index, 'after')
  }
}

// A collapsed row's height is auto, which cannot be animated closed. Pinning the height as the
// row leaves gives the collapse a starting point.
function pinRowHeight(target: Element) {
  const row = target as HTMLElement
  row.style.height = `${row.offsetHeight}px`
}

/** A widget's share of the row it is in, which a horizontal resize actually sets. */
function getWidgetShare(widget: Widget) {
  return `${Math.round((widget.width / widgetWidthSubdivisions) * 100)}%`
}

function isHeld(widget: Widget) {
  return drop.active && workspace.drag?.widgets.some((held) => held.id === widget.id) === true
}

// Expressed as a share of the row rather than pixels. Pixel widths overflow the row whenever the
// box changes size, as a carousel slide does when it gains a scrollbar.
function getWidgetWidthStyle(widget: Widget, isLast: boolean) {
  const units = drop.plan?.widths[widget.id] ?? pointerWidths?.[widget.id] ?? widget.width
  const width = `${((units / widgetWidthSubdivisions) * 100).toFixed(4)}%`

  // The last widget has no ceiling so it absorbs the rounding remainder. It keeps a floor so a
  // widget arriving in the last place animates open rather than jumping to full size.
  return isLast ? { minWidth: width } : { maxWidth: width, minWidth: width }
}

/** Take a row to `height`, moving the surrounding box by the same amount where the row fills it.

A filling row's own height is not what renders so moving the box is what makes the drag visible.
A row sized to its contents starts the drag from where it stands, so its first step moves nothing.
*/
function setRowHeight(row: WidgetRow, index: number, height: number) {
  pointerRowHeight = { id: row.id, height }
  snappingRow = null
  const least = Math.max(...row.widgets.map(widgetMinHeight))
  const snapped = Math.max(least, roundTo(height, rowHeightStep))
  const change = row.height === 'auto' ? 0 : snapped - row.height
  row.height = snapped

  if (host != null && host.height !== 'auto' && isFilling(row, index)) {
    host.height = Math.max(shortestHost, host.height + change)
  }

  for (const companion of rowCompanions) {
    const companionLeast = Math.max(...companion.row.widgets.map(widgetMinHeight))
    companion.row.height = Math.max(
      companionLeast,
      roundTo(companion.start + snapped - rowStart, rowHeightStep),
    )
  }
}

/** The increment a row's height snaps to. */
const rowHeightStep = 5

/** The height `row` stands at on screen. */
function measureRow(row: WidgetRow) {
  return element?.querySelector<HTMLElement>(`[data-row="${row.id}"]`)?.offsetHeight ?? 0
}

/** The height a row is drawn at. A row sized to its contents holds the height it had when a drag
began, so it does not shrink under the widgets leaving it. */
function rowHeightStyle(row: WidgetRow) {
  if (row.collapsed) {
    return undefined
  }

  if (row.height !== 'auto') {
    return `${pointerRowHeight?.id === row.id ? pointerRowHeight.height : row.height}px`
  }

  const shown = drop.active ? drop.shownHeight(row.id) : null
  return shown == null ? undefined : `${shown}px`
}

function setWidgetWidth(row: WidgetRow, widget: Widget, column: number, pixels: number) {
  if (layoutWidth == null) {
    return
  }

  const units = (pixels / layoutWidth) * widgetWidthSubdivisions
  widget.width = Math.round(units)
  resolveWidgetWidths(row.widgets, column, 'after')
  resizeWidthCompanions(widget)

  // The next widget gives or takes the part of a unit the snap left out. The last one needs no
  // help, as it grows into whatever room is left.
  const next = row.widgets[column + 1]
  const drawn = Object.fromEntries(row.widgets.map((other) => [other.id, other.width]))
  if (next != null && column + 1 < row.widgets.length - 1) {
    const surplus = Math.min(units - widget.width, next.width - 1)
    drawn[widget.id] = widget.width + surplus
    drawn[next.id] = next.width - surplus
  } else {
    drawn[widget.id] = units
  }

  pointerWidths = drawn
  snappingRow = null
}

/** The narrowest a widget is sized to by its edges, in pixels. */
const minimumWidgetWidth = 100

/** How far an edge grip reaches into a widget and out into the gap beside it, in pixels. The
outer reach is half the gap, so the grips of two widgets facing each other meet in its middle. */
const edgeReachInside = 5
const edgeReachOutside = 4

/** A card's corner radius, `rounded-md`, which an edge's line stops short of. */
const cardCornerRadius = 6

/** Size the widget at `column` from its leading edge. The widget before it gives or takes the
difference and the rest of the row stays put, as the edge between them is all that moves. */
function setWidgetWidthFromStart(row: WidgetRow, column: number, pixels: number) {
  const widget = row.widgets[column]
  const before = row.widgets[column - 1]
  if (layoutWidth == null || widget == null || before == null) {
    return
  }

  const pair = widget.width + before.width
  const least = Math.ceil((minimumWidgetWidth / layoutWidth) * widgetWidthSubdivisions)
  const units = Math.min(
    Math.max((pixels / layoutWidth) * widgetWidthSubdivisions, least),
    pair - least,
  )

  widget.width = Math.round(units)
  before.width = pair - widget.width
  resizeWidthCompanions(widget)
  pointerWidths = { [widget.id]: units, [before.id]: pair - units }
  snappingRow = null
}

/** Below this a carousel or a tab strip has no room left for the thing it is made of. */
const shortestHost = 80

/** Whether this row takes a share of the height left over. A collapsed row never does, being
already as short as it goes. */
function isFilling(row: WidgetRow, index: number) {
  if (expand === 'none' || row.collapsed) {
    return false
  }

  if (expand === 'even') {
    return true
  }

  return expand === 'first' ? index === 0 : index === rows.length - 1
}

/** Open the widget composer on the end of the layout: a row of its own, or the end of a flex
layout's one row. */
function composeAtEnd() {
  workspace.compose(
    arrange === 'flex'
      ? { layout: layoutId, row: 0, column: layout[0]?.widgets.length ?? 0 }
      : { layout: layoutId, row: layout.length, column: null },
  )
}

/** The widgets of a flex layout, which holds them all in its one row. */
const flexRow = $computed(() => rows[0] ?? null)

onMounted(() => {
  for (const row of layout) {
    resolveWidgetWidths(row.widgets)
  }
})

// The box the drop marker is placed against, and what the drag measures this layout by.
defineExpose({ element: $$(element) })
</script>

<template>
  <div ref="element" :class="[$style.root, shrink && $style.rootFitting]" data-layout>
    <!-- An empty layout offers the same add button the workspace carries under its own layout,
    since a widget can otherwise only arrive by drag. -->
    <div
      v-if="rows.length === 0"
      class="flex min-h-[120px] flex-auto flex-col items-center justify-center"
      @pointerdown="workspace.focusLayout(layoutId)"
    >
      <c-tooltip text="Add Widget">
        <c-button
          aria-label="Add Widget"
          class="rounded-full"
          :icon="icons.add"
          size="xs"
          @click="composeAtEnd"
        />
      </c-tooltip>
    </div>
    <!-- Marks where the widget lands, faint while the target is held so it reads as a proposal.
    Drawn only until the target has been held briefly so a pointer crossing the workspace does not
    rearrange everything it passes. Keyed on its place so each new target fades in afresh, and fades
    out as the room opens or the target moves on. -->
    <transition
      :leave-active-class="$style.dropMarkerLeaving"
      :leave-to-class="$style.dropMarkerGone"
      @before-leave="(line: Element) => line.removeAttribute('data-drop-marker')"
    >
      <div
        v-if="drop.marker != null && drop.marker.layout === layoutId"
        :key="`${drop.marker.left},${drop.marker.top},${drop.marker.width},${drop.marker.height}`"
        :class="$style.dropMarker"
        data-drop-marker
        :style="{
          left: `${drop.marker.left}px`,
          top: `${drop.marker.top}px`,
          width: `${drop.marker.width}px`,
          height: `${drop.marker.height}px`,
        }"
      />
    </transition>
    <!-- A flex layout wraps its widgets at their own sizes, centered in the room it is given. Its
    one row carries `data-row` so a drag measures its height as it does any row's. Its widgets
    slide aside to make room for one in hand, the way tabs do. -->
    <transition-group
      v-if="arrange === 'flex' && flexRow != null"
      class="group/flex flex min-h-full flex-wrap items-center justify-center gap-x-1.5 gap-y-3 py-2"
      :data-row="flexRow.id"
      :move-class="$style.rowMove"
      tag="div"
    >
      <div
        v-for="(widget, j) in flexRow.widgets"
        :key="widget.id"
        class="relative inline-flex max-w-full"
        data-widget
      >
        <c-workspace-widget-placeholder
          v-if="isHeld(widget)"
          :size="drop.liftedSize(widget.id)"
          :widget="widget"
        />
        <c-workspace-widget
          v-else
          :column="j"
          :container="flexRow"
          :layout-id="layoutId"
          :row="0"
          :widget="widget"
        />
      </div>
      <!-- The anchor spends no room in the line, so the button hangs past the last widget rather
      than wrapping alone or skewing the centering. Offered only while the layout is pointed at,
      so a finished layout reads as its widgets alone. -->
      <div v-if="!drop.active" key="add" class="relative w-0 self-stretch">
        <c-tooltip text="Add Widget">
          <c-button
            aria-label="Add Widget"
            :class="[
              'absolute top-1/2 left-0 -translate-y-1/2 opacity-0 transition-opacity duration-150',
              'group-hover/flex:opacity-60 hover:opacity-100 focus:opacity-100',
            ]"
            :icon="icons.add"
            size="xs"
            variant="ghost"
            @click="composeAtEnd"
          />
        </c-tooltip>
      </div>
    </transition-group>
    <!-- Rows slide to their new positions, which reads as movement rather than a redraw.
    Rendered under a tag of its own since move testing needs an element and a fragment has
    none. -->
    <transition-group
      v-else-if="arrange === 'rows'"
      :class="[
        $style.rows,
        expand !== 'none' && $style.rowsFilling,
        shrink && $style.rowsShrinking,
      ]"
      :enter-active-class="$style.rowEnterActive"
      :enter-from-class="$style.rowEnterFrom"
      :leave-active-class="$style.rowClosing"
      :leave-to-class="$style.rowClosed"
      :move-class="$style.rowMove"
      tag="div"
      @before-leave="pinRowHeight"
    >
      <div
        v-for="(row, i) in rows"
        :key="row.id"
        class="relative w-full"
        :class="[
          isFilling(row, i) && $style.rowFilling,
          snappingRow === row.id && $style.rowSnapping,
        ]"
        :data-row="row.id"
        :style="{ height: rowHeightStyle(row) }"
      >
        <!-- A row is sized in pixels so its readout shows pixels where a widget's shows its
        share. -->
        <div v-if="resizingRow === row" :class="[$style.share, 'flex items-center justify-center']">
          <span :class="$style.shareValue">
            {{ row.height === 'auto' ? 'Auto' : `${Math.round(row.height)}px` }}
          </span>
        </div>
        <!-- The box the widgets are laid out across. Move measurement lays out a copy in here,
        and a boxless wrapper would land that copy among the widgets it is measuring. -->
        <transition-group
          class="flex h-full w-full flex-nowrap"
          :enter-active-class="$style.widgetOpening"
          :enter-from-class="$style.widgetClosed"
          :leave-active-class="drop.active ? undefined : $style.widgetOpening"
          :leave-to-class="drop.active ? undefined : $style.widgetClosed"
          tag="div"
        >
          <div
            v-for="(widget, j) in row.widgets"
            :key="widget.id"
            class="relative"
            :class="[
              j < row.widgets.length - 1 ? 'shrink' : 'grow',
              drop.active || snappingRow === row.id ? $style.widgetResizing : undefined,
              row.widgets.length === 1
                ? ''
                : j === 0
                  ? 'pr-1'
                  : j === row.widgets.length - 1
                    ? 'pl-1'
                    : 'px-1',
            ]"
            data-widget
            :style="getWidgetWidthStyle(widget, j === row.widgets.length - 1)"
          >
            <!-- Each widget's own edges size it. Its bottom edge sets its row's height, and its
            side edges trade width with the neighbor across the gap. The grips sit on the card's
            edges inside the cell's padding, their lines stopping short of the rounded corners. -->
            <c-resize-handle
              v-if="!drop.active && !row.collapsed"
              class="absolute bottom-0 z-[1]"
              :class="[
                j > 0 ? 'left-1' : 'left-0',
                j < row.widgets.length - 1 ? 'right-1' : 'right-0',
              ]"
              direction="vertical"
              :inset="cardCornerRadius"
              label="Row Height"
              :measure="() => measureRow(row)"
              :min="Math.max(...row.widgets.map(widgetMinHeight))"
              :model-value="row.height === 'auto' ? null : row.height"
              :reach="[edgeReachInside, edgeReachOutside]"
              @reset="row.height = 'auto'"
              @settle="snap(row)"
              @update:dragging="(dragging: boolean) => onRowDragging(row, dragging)"
              @update:model-value="(value: number) => setRowHeight(row, i, value)"
            />
            <c-resize-handle
              v-if="hasWidth && !drop.active && j > 0"
              class="absolute inset-y-0 left-1 z-[1]"
              direction="horizontal"
              :inset="cardCornerRadius"
              label="Widget Width"
              leading
              :measure="() => (widget.width / widgetWidthSubdivisions) * (layoutWidth ?? 0)"
              :min="minimumWidgetWidth"
              :model-value="null"
              :reach="[edgeReachOutside, edgeReachInside]"
              @settle="snap(row)"
              @update:dragging="(dragging: boolean) => onWidthDragging(widget, dragging)"
              @update:model-value="(pixels: number) => setWidgetWidthFromStart(row, j, pixels)"
            />
            <c-resize-handle
              v-if="hasWidth && !drop.active && j < row.widgets.length - 1"
              class="absolute inset-y-0 right-1 z-[1]"
              direction="horizontal"
              :inset="cardCornerRadius"
              label="Widget Width"
              :measure="() => (widget.width / widgetWidthSubdivisions) * (layoutWidth ?? 0)"
              :min="minimumWidgetWidth"
              :model-value="null"
              :reach="[edgeReachInside, edgeReachOutside]"
              @settle="snap(row)"
              @update:dragging="(dragging: boolean) => onWidthDragging(widget, dragging)"
              @update:model-value="(pixels: number) => setWidgetWidth(row, widget, j, pixels)"
            />
            <!-- Every widget in the row shows its share while one is being sized since giving
            one width takes it from the others. The one under the hand is highlighted. -->
            <div
              v-if="resizing != null && row.widgets.includes(resizing)"
              :class="[
                $style.share,
                'flex items-center justify-center',
                widget !== resizing && 'opacity-55',
              ]"
            >
              <span :class="$style.shareValue">{{ getWidgetShare(widget) }}</span>
            </div>
            <c-workspace-widget-placeholder
              v-if="isHeld(widget)"
              :size="drop.liftedSize(widget.id)"
              :widget="widget"
            />
            <c-workspace-widget
              v-else
              :column="j"
              :container="row"
              :layout-id="layoutId"
              :row="i"
              :widget="widget"
            />
          </div>
        </transition-group>
      </div>
    </transition-group>
  </div>
</template>

<style module>
/* Movement starts at once and comes to rest so the layout reads as settling. `--settle` is the
one knob for how long the layout takes after a change. */
.root {
  --ease-out: cubic-bezier(0.2, 0, 0, 1);
  --settle: 240ms;
  --fade: 210ms;

  position: relative;
  min-height: 100%;

  /* A column so an empty layout can take its full height. The box also keeps the rows' margins
  inside it since escaping margins would make a filling layout taller than its container. */
  display: flex;
  flex-direction: column;
}

/* Row spacing lives here as a gap since margins between flex items do not collapse and would
double the spacing in a filling layout. */
.rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 0;
}

/* Rows span the layout's height so leftover height can be given to one of them. Only rows marked
as filling may take more. */
.rowsFilling {
  flex: 1 1 auto;
  min-height: 0;
}

.rows > * {
  flex: 0 0 auto;
}

/* Only the filling rows are squeezed so height taken from a slide comes out of the row taking
up the slack rather than out of all of them evenly. */
.rowsShrinking {
  min-height: 0;
}

.rowsShrinking > * {
  flex-shrink: 0;
}

/* Grows from the dragged height rather than replacing it so a filling row is never shorter than
it was asked to be. */
.rows > .rowFilling {
  flex: 1 1 auto;
  min-height: 0;
}

/* Fills and is capped at any definite height it is given. An empty slide then has a box to drop
onto, and a layout allowed to grow would scroll instead of squeezing its rows. */
.rootFitting {
  height: 100%;
  min-height: 0;
}

/* Drawn at the next target without animating between targets since a line sliding between
orientations would depict a change the layout is not making. */
.dropMarker {
  position: absolute;
  z-index: 2;
  border-radius: 2px;
  background-color: var(--ui-primary);
  pointer-events: none;
  opacity: 0.45;
  animation: dropMarkerFade var(--fade) ease-out;
}

@keyframes dropMarkerFade {
  from {
    opacity: 0;
  }
}

/* A line fades out as the room opens or the target moves on, no longer marking a target. */
.dropMarkerLeaving {
  transition: opacity var(--fade) ease-out;
}

.dropMarkerGone {
  opacity: 0;
}

/* Laid over the widget, dimming it so the row reads as a set of shares. */
.share {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
  background-color: var(--console-scrim);
}

/* On a chip of its own so the number stays legible over any widget content. */
.shareValue {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: var(--text-sm);
  font-variant-numeric: tabular-nums;
  background-color: var(--console-overlay);
  color: var(--console-on-overlay);
}

/* Rows already in place slide to their new positions. */
.rowMove {
  transition: transform var(--settle) var(--ease-out);
}

/* A row arriving, such as the room a held widget opens, grows from nothing so the rows after it
slide away rather than jump. `interpolate-size` lets a row sized to its contents grow to `auto`
where the browser supports it. */
.rowEnterActive {
  overflow: hidden;
  interpolate-size: allow-keywords;
  transition:
    height var(--settle) var(--ease-out),
    opacity var(--fade) ease-out;
}

.rowEnterFrom {
  height: 0 !important;
  opacity: 0;
}

/* A departing row closes, margins included, or the gap it sat in would remain. */
.rowClosing {
  overflow: hidden;
  transition:
    height var(--settle) var(--ease-out),
    margin var(--settle) var(--ease-out),
    opacity var(--fade) ease-out;
}

.rowClosed {
  height: 0 !important;
  margin-top: 0 !important;
  margin-bottom: 0 !important;
  opacity: 0;
}

/* A widget joining or leaving a row opens and closes rather than appearing at its full width, so
the room it takes is seen being made for it. */
.widgetOpening {
  overflow: hidden;
  transition:
    min-width var(--settle) var(--ease-out),
    max-width var(--settle) var(--ease-out),
    opacity var(--settle) ease-out;
}

/* Overrides the widths set inline from the layout. The basis goes too, or a widget sizing from
its contents would open from its content width rather than from nothing. */
.widgetClosed {
  flex-basis: 0 !important;
  min-width: 0 !important;
  max-width: 0 !important;
  opacity: 0;
}

/* While a widget is in hand, or while sizes drawn under the pointer ease onto their snapped
values. Elsewhere a width that eases would lag the pointer moving an edge. */
.widgetResizing {
  transition:
    min-width var(--settle) var(--ease-out),
    max-width var(--settle) var(--ease-out);
}

.rowSnapping {
  transition: height var(--settle) var(--ease-out);
}
</style>

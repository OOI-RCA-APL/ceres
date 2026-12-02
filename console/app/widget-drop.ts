import { useEventListener } from '@vueuse/core'
import { computed, inject, onScopeDispose, provide, reactive } from 'vue'

import { widgetDropInjectionKey } from '@/symbols'
import {
  arrangeAccepts,
  createButtonBar,
  type LayoutArrange,
  layoutsWithin,
  planWidgetsInsert,
  planWidgetsMove,
  resolveWidths,
  type WidgetGroupSide,
  widgetWidthSubdivisions,
  type WidgetPlacement,
  type WidgetRow,
  type Widget,
  type WorkspaceContext,
} from '@/workspace'
import { cssPixels, drawnPixels } from '@/zoom'

/** The band inside a widget's edge that counts as its frame, about a widget's usual padding. */
const WIDGET_FRAME_BAND = 8

/** Whether `event` lands on the frame of the widget `card`, its header, its padding or the band
inside its edge, rather than on what the widget shows or on a widget nested in it. */
export function isOnWidgetFrame(event: MouseEvent, card: Element): boolean {
  const target = event.target
  if (!(target instanceof Element) || target.closest('[data-widget-id]') !== card) {
    return false
  }

  // A bare widget is all content, its own press starting any drag.
  if (card.hasAttribute('data-widget-bare')) {
    return false
  }

  if (target.hasAttribute('data-widget-frame') || target.closest('[data-widget-header]') != null) {
    return true
  }

  const bounds = card.getBoundingClientRect()
  return (
    event.clientX - bounds.left < WIDGET_FRAME_BAND ||
    bounds.right - event.clientX < WIDGET_FRAME_BAND ||
    event.clientY - bounds.top < WIDGET_FRAME_BAND ||
    bounds.bottom - event.clientY < WIDGET_FRAME_BAND
  )
}

/** Region-based drop targeting for the widgets of a workspace.

The gap between two rows opens a row of its own there. Inside a row, the outer third of a widget's
width drops in beside that widget, and the middle third is the one place with no target, which is
where a widget is let go of to leave the layout as it was.

A target is drawn as a line first and only opens the layout once it has been held so a pointer
travelling across the workspace says where it is without rearranging everything it passes. A flex
layout opens at once instead, and bare widgets in hand are drawn under the pointer as themselves.

A workspace has more than one layout to aim at since every carousel slide on screen is arranged
the same way the workspace is. Each one on screen registers itself, and the pointer is answered for
by the innermost it is over so a widget is dragged into a slide and back out again in one motion.

The layouts a drop is measured against are the ones with the held widget already taken out, worked
out once when the drag begins. Nothing is measured again after that so the preview opening under
the pointer cannot shift the target the pointer is aiming at.
*/

/** How far the pointer travels before a press on a widget's header counts as a drag. */
const activationDistance = 5

/** How far outside the layout a drop still lands inside it. */
const edgeMargin = 40

/** How far past the first and last rows a drop still lands at the seam over or under them.

Every other seam is a gap with a row on each side to reach it from, and overshooting one lands in
the row beyond it. These two have nothing beyond them to overshoot into so all the empty page over
the first row and under the last belongs to them, and a row can be opened at either end without
having to find a gap at all.
*/
const outerReach = 240

/** How long a target is held before the layout opens for it.

Opening moves whatever the widget is arriving among so a pointer travelling across several targets
would have the page rearranging under it the entire way. Until this elapses the target is drawn as
a line, which says where the widget lands without anything having to move for it, and the layout
only opens once the hand has settled on somewhere.
*/
const targetDwell = 300

/** How thick that line is drawn. */
const markerThickness = 3

/** The most of its own height a row gives up to the seams either side of it.

The gap between two rows is a few pixels of nothing, which is a hard thing to land a pointer on, so
each row lends the seams beside it some of its own edge. Waiting a target out before the layout
opens for it is what makes this affordable since reaching over a seam on the way somewhere else
costs a line being drawn and nothing more.
*/
const largestBand = 48

type WidgetBounds = { left: number; right: number }

type RowBounds = { top: number; bottom: number; widgets: WidgetBounds[] }

/** Measure the rows and their widgets, relative to the box they are laid out in.

Only what this layout lays out itself. A carousel on one of its rows holds layouts of its own, and
their rows and widgets sit inside these ones while belonging to them rather than here.
*/
function measure(element: HTMLElement): RowBounds[] {
  const origin = element.getBoundingClientRect()
  const rows = [...element.querySelectorAll('[data-row]')].filter(
    (row) => row.closest('[data-layout]') === element,
  )

  return rows.map((row) => {
    const bounds = row.getBoundingClientRect()

    return {
      top: bounds.top - origin.top,
      bottom: bounds.bottom - origin.top,
      widgets: [...row.querySelectorAll('[data-widget]')]
        .filter((widget) => widget.closest('[data-row]') === row)
        .map((widget) => {
          const cell = widget.getBoundingClientRect()

          return { left: cell.left - origin.left, right: cell.right - origin.left }
        }),
    }
  })
}

/** Adjust measurements to the layout that taking the held widgets out of it leaves behind. */
function withoutHeld(bounds: RowBounds[], layout: WidgetRow[], held: Set<string>): RowBounds[] {
  const remainder: RowBounds[] = []
  let risen = 0

  for (const [index, measured] of bounds.entries()) {
    const widgets = layout[index]?.widgets ?? []
    const remaining = widgets.filter((widget) => !held.has(widget.id))

    if (remaining.length === 0) {
      // The row goes with the widgets, and everything under it rises by the room that row took up.
      const below = bounds[index + 1] ?? null
      risen += below != null ? below.top - measured.top : 0
      continue
    }

    const top = measured.top - risen
    const bottom = measured.bottom - risen

    if (remaining.length === widgets.length) {
      remainder.push({ top, bottom, widgets: measured.widgets })
      continue
    }

    // The widgets left in the row spread across the width the held ones give up.
    const resolved = resolveWidths(remaining.map((widget) => widget.width))
    const left = (measured.widgets[0] as WidgetBounds).left
    const right = (measured.widgets[measured.widgets.length - 1] as WidgetBounds).right

    let x = left
    const cells = resolved.map((units) => {
      const cell = { left: x, right: x + ((right - left) * units) / widgetWidthSubdivisions }
      x = cell.right

      return cell
    })

    if (cells.length > 0) {
      ;(cells[cells.length - 1] as WidgetBounds).right = right
    }

    remainder.push({ top, bottom, widgets: cells })
  }

  return remainder
}

/** Where a placement sits, before it is told which layout it belongs to. */
type Target = Omit<WidgetPlacement, 'layout'>

function resolveColumn(row: RowBounds, index: number, x: number): Target | null {
  const widgets = row.widgets
  const first = widgets[0] ?? null
  const last = widgets[widgets.length - 1] ?? null
  if (first == null || last == null) {
    return null
  }
  if (x <= first.left) {
    return { row: index, column: 0 }
  }
  if (x >= last.right) {
    return { row: index, column: widgets.length }
  }

  for (const [column, widget] of widgets.entries()) {
    if (x > widget.right) {
      continue
    }

    // Between two widgets, which is the same seam whichever side it is approached from.
    if (x < widget.left) {
      return { row: index, column }
    }

    const third = (widget.right - widget.left) / 3
    if (x < widget.left + third) {
      return { row: index, column }
    }
    if (x > widget.right - third) {
      return { row: index, column: column + 1 }
    }

    return null
  }

  return null
}

/** How much of a row's height belongs to the seams above and below it.

Never more than a third so however short a row is there is always a middle left over to drop
beside the widgets in it.
*/
function bandOf(row: RowBounds): number {
  const height = row.bottom - row.top

  return Math.min(largestBand, height / 3)
}

/** Where a seam sits, halfway across the gap the rows leave between them. */
function seamOf(bounds: RowBounds[], row: number): number | null {
  const above = bounds[row - 1] ?? null
  const below = bounds[row] ?? null

  if (above != null && below != null) {
    return (above.bottom + below.top) / 2
  }
  if (below != null) {
    return below.top - 4
  }
  if (above != null) {
    return above.bottom + 4
  }

  return null
}

/** The line drawn where a widget lands, before the layout opens to take it.

Placed against the layout it names since the layouts on screen are nested and a line drawn in one
means nothing measured against another.
*/
export type DropMarker = {
  layout: string
  left: number
  top: number
  width: number
  height: number
}

/** Work out where that line goes, across a seam or down between two widgets in a row. */
function markerOf(
  bounds: RowBounds[],
  width: number,
  placement: WidgetPlacement,
): DropMarker | null {
  const layout = placement.layout

  if (placement.column == null) {
    const y = seamOf(bounds, placement.row)

    return y == null
      ? null
      : { layout, left: 0, top: y - markerThickness / 2, width, height: markerThickness }
  }

  const row = bounds[placement.row] ?? null
  if (row == null) {
    return null
  }

  // Between the widgets it is going between, and against the outer edge at either end of the row.
  const before = row.widgets[placement.column - 1] ?? null
  const after = row.widgets[placement.column] ?? null
  const x =
    before != null && after != null
      ? (before.right + after.left) / 2
      : (after?.left ?? before?.right ?? null)
  if (x == null) {
    return null
  }

  return {
    layout,
    left: x - markerThickness / 2,
    top: row.top,
    width: markerThickness,
    height: row.bottom - row.top,
  }
}

function samePlacement(one: WidgetPlacement | null, other: WidgetPlacement | null): boolean {
  if (one == null || other == null) {
    return one === other
  }

  return (
    one.layout === other.layout &&
    one.row === other.row &&
    one.column === other.column &&
    one.group?.target === other.group?.target &&
    one.group?.side === other.group?.side
  )
}

function resolveTarget(bounds: RowBounds[], width: number, x: number, y: number): Target | null {
  const first = bounds[0] ?? null
  const last = bounds[bounds.length - 1] ?? null

  // A layout with nothing left in it is all one target since there are no rows to aim between and
  // an empty carousel slide has to be reachable before anything can be put on it.
  if (first == null || last == null) {
    return { row: 0, column: null }
  }
  if (x < -edgeMargin || x > width + edgeMargin) {
    return null
  }
  if (y < first.top - outerReach || y > last.bottom + outerReach) {
    return null
  }

  // A seam reaches into the rows either side of it as well as across the gap between them so it
  // is a band to aim at rather than a line. What is left in the middle of a row is for dropping
  // beside the widgets in it.
  for (const [index, row] of bounds.entries()) {
    const band = bandOf(row)
    if (y < row.top + band) {
      return { row: index, column: null }
    }

    // Past this row and into the next one's middle so the next row claims the pointer.
    const below = bounds[index + 1] ?? null
    if (below != null && y >= below.top + bandOf(below)) {
      continue
    }

    if (y > row.bottom - band) {
      return { row: index + 1, column: null }
    }

    return resolveColumn(row, index, x)
  }

  return { row: bounds.length, column: null }
}

/** Where a widget of a flex layout stands, relative to the box the layout is laid out in. */
type ItemBounds = { left: number; right: number; top: number; bottom: number }

/** The widgets of a flex layout, in layout order. Only its own, as `measure` reads rows. */
function measureItems(element: HTMLElement): ItemBounds[] {
  const origin = element.getBoundingClientRect()

  return [...element.querySelectorAll('[data-widget]')]
    .filter((widget) => widget.closest('[data-layout]') === element)
    .map((widget) => {
      const cell = widget.getBoundingClientRect()

      return {
        left: cell.left - origin.left,
        right: cell.right - origin.left,
        top: cell.top - origin.top,
        bottom: cell.bottom - origin.top,
      }
    })
}

/** The items a flex layout keeps once the held widgets leave its one row. Positions stay as
measured, since the rest only close up and a drop aims between neighbors either way. */
function itemsWithoutHeld(items: ItemBounds[], rows: WidgetRow[], held: Set<string>): ItemBounds[] {
  const widgets = rows[0]?.widgets ?? []
  return items.filter((_, index) => {
    const widget = widgets[index]
    return widget == null || !held.has(widget.id)
  })
}

/** The wrapped lines of a flex layout, as runs of item indices. A line starts wherever an item
stands left of the one before it. */
function linesOf(items: ItemBounds[]): number[][] {
  const lines: number[][] = []
  for (const [index, item] of items.entries()) {
    const previous = items[index - 1]
    const line = lines[lines.length - 1]
    if (line == null || previous == null || item.left <= previous.left) {
      lines.push([index])
    } else {
      line.push(index)
    }
  }

  return lines
}

/** How far a point lies above or below a run of items, zero inside it. */
function distanceToLine(items: ItemBounds[], line: number[], y: number): number {
  const top = Math.min(...line.map((index) => (items[index] as ItemBounds).top))
  const bottom = Math.max(...line.map((index) => (items[index] as ItemBounds).bottom))

  return Math.max(top - y, y - bottom, 0)
}

/** Where a point drops into a flex layout: before the first item on its line whose middle it is
left of, or after the line's last item. */
function resolveFlexTarget(
  items: ItemBounds[],
  width: number,
  x: number,
  y: number,
): Target | null {
  const lines = linesOf(items)
  if (lines.length === 0) {
    return { row: 0, column: null }
  }

  const top = Math.min(...items.map((item) => item.top))
  const bottom = Math.max(...items.map((item) => item.bottom))
  if (x < -edgeMargin || x > width + edgeMargin) {
    return null
  }
  if (y < top - outerReach || y > bottom + outerReach) {
    return null
  }

  const line = lines.reduce((nearest, candidate) =>
    distanceToLine(items, candidate, y) < distanceToLine(items, nearest, y) ? candidate : nearest,
  )
  const before = line.find((index) => {
    const item = items[index] as ItemBounds
    return x < (item.left + item.right) / 2
  })

  return { row: 0, column: before ?? (line[line.length - 1] as number) + 1 }
}

/** The line between two items of a flex layout, or beside the one item a placement borders. An
index that ends one line and starts the next is drawn at the end of the first. */
function flexMarkerOf(items: ItemBounds[], placement: WidgetPlacement): DropMarker | null {
  const column = placement.column ?? 0
  const before = items[column - 1] ?? null
  const after = items[column] ?? null
  const sameLine = before != null && after != null && after.left > before.left

  let x: number
  let edges: ItemBounds
  if (sameLine) {
    x = (before.right + after.left) / 2
    edges = {
      left: x,
      right: x,
      top: Math.min(before.top, after.top),
      bottom: Math.max(before.bottom, after.bottom),
    }
  } else if (before != null) {
    x = before.right + markerThickness
    edges = before
  } else if (after != null) {
    x = after.left - markerThickness
    edges = after
  } else {
    return null
  }

  return {
    layout: placement.layout,
    left: x - markerThickness / 2,
    top: edges.top,
    width: markerThickness,
    height: edges.bottom - edges.top,
  }
}

/** A layout as a drag measured it: rows with their widgets, or a flex layout's items. */
type LayoutGeometry =
  { arrange: 'rows'; rows: RowBounds[] } | { arrange: 'flex'; items: ItemBounds[] }

/** How far above and below a widget a group with it still forms, a bar of buttons being short. */
const groupReach = 8

/** How far to either side of a widget a group with it still forms, about a button's width. */
const groupBesideReach = 48

/** Which side of `bounds` a point at `x` is on. */
function sideOf(bounds: DOMRect, x: number): WidgetGroupSide {
  return x < bounds.left + bounds.width / 2 ? 'before' : 'after'
}

/** Whether the client point `x`, `y` is on `bounds`, or above or below it within `groupReach`. */
function isOn(bounds: DOMRect, x: number, y: number): boolean {
  return (
    x >= bounds.left &&
    x <= bounds.right &&
    y >= bounds.top - groupReach &&
    y <= bounds.bottom + groupReach
  )
}

/** Whether a point is beside the widget a cell shows at `bounds`: level with it, or above or below
it within `groupReach`, and no further to either side than `groupBesideReach`. The rest of the
cell still places widgets in rows, which keeps a drop back into the room a carried widget left
from grouping it with a neighbor that slid over. */
function isBeside(cell: DOMRect, bounds: DOMRect, x: number, y: number): boolean {
  return (
    x >= Math.max(cell.left, bounds.left - groupBesideReach) &&
    x <= Math.min(cell.right, bounds.right + groupBesideReach) &&
    y >= Math.max(cell.top, bounds.top - groupReach) &&
    y <= Math.min(cell.bottom, bounds.bottom + groupReach)
  )
}

/** What a bare widget card shows, the part a pointer has to be level with to group with it. */
function shownBy(card: Element | null): Element | null {
  return card?.firstElementChild ?? null
}

/** Bare widgets in hand, drawn under the pointer as themselves.

`copies` are static copies of what each widget showed, the pressed one first, taken out of the
accessibility tree and stripped of IDs so the page keeps one of each. `grab` is where the press
landed on the pressed widget, so the copy stays held at the point it was picked up by.
*/
export type WidgetLift = {
  copies: HTMLElement[]
  grab: { x: number; y: number }
}

/** A static copy of `element`, without the IDs and widget markers a drag or a label would find. */
function liftedCopy(element: Element): HTMLElement {
  const copy = element.cloneNode(true) as HTMLElement
  for (const node of [copy, ...copy.querySelectorAll('*')]) {
    node.removeAttribute('id')
    node.removeAttribute('for')
    node.removeAttribute('data-widget-id')
  }

  return copy
}

function targetIn(geometry: LayoutGeometry, width: number, x: number, y: number): Target | null {
  return geometry.arrange === 'rows'
    ? resolveTarget(geometry.rows, width, x, y)
    : resolveFlexTarget(geometry.items, width, x, y)
}

function markerIn(
  geometry: LayoutGeometry,
  width: number,
  placement: WidgetPlacement,
): DropMarker | null {
  const marker =
    geometry.arrange === 'rows'
      ? markerOf(geometry.rows, width, placement)
      : flexMarkerOf(geometry.items, placement)

  // Measured in drawn pixels and drawn in CSS ones.
  return marker == null
    ? null
    : {
        layout: marker.layout,
        left: cssPixels(marker.left),
        top: cssPixels(marker.top),
        width: cssPixels(marker.width),
        height: cssPixels(marker.height),
      }
}

/** The placement at the end of a layout, for a drop onto something standing for all of it. */
function endOf(geometry: LayoutGeometry): Target {
  if (geometry.arrange === 'rows') {
    return { row: geometry.rows.length, column: null }
  }

  return { row: 0, column: geometry.items.length === 0 ? null : geometry.items.length }
}

/** A layout on screen, which a drag may aim at for as long as it stays there. */
export type LayoutRegistration = {
  id: string
  rows: () => WidgetRow[]
  arrange: () => LayoutArrange
  element: () => HTMLElement | null
}

/** A layout as a drag holds it, measured once and left alone for the rest of the drag. */
type MeasuredLayout = {
  id: string
  element: HTMLElement
  geometry: LayoutGeometry
  width: number

  /** How deep in the page it sits so the innermost layout under the pointer wins. */
  depth: number
}

function depthOf(element: HTMLElement): number {
  let depth = 0
  for (let parent = element.parentElement; parent != null; parent = parent.parentElement) {
    depth++
  }

  return depth
}

/** The layout a point belongs to, and whether the point picked it out as a whole.

A point over a layout says whereabouts in it the widget goes. A point over something standing for
a layout, such as a tab in a strip, says only which layout, since the tab is not the page and has
no whereabouts to offer.
*/
type Claim = { layout: MeasuredLayout; entire: boolean }

/** A drag in progress, as the layouts it is measured against read it. */
export type WidgetDrop = ReturnType<typeof createWidgetDrop>

function createWidgetDrop(workspace: WorkspaceContext) {
  const registered = new Map<string, LayoutRegistration>()

  let measured: MeasuredLayout[] = []

  /** How tall each row stood when the drag began, by row ID. */
  const shown = new Map<string, number>()
  let origin: { x: number; y: number } | null = null
  let begun = false
  /** A press on a picked-out bare widget defers letting go of the selection to its release. */
  let clearOnRelease = false

  let active = $ref(false)
  let placement = $ref<WidgetPlacement | null>(null)
  let lift = $shallowRef<WidgetLift | null>(null)

  /** How large each lifted widget stood, by widget ID, for the room left open where it lands. */
  const liftedSizes = new Map<string, { width: number; height: number }>()

  // Whether the layout has opened for the placement, which every target earns the same way, by
  // being held rather than only passed over.
  let opened = $ref(false)
  let marker = $ref<DropMarker | null>(null)
  let dwell: ReturnType<typeof setTimeout> | null = null

  /** The section a drop onto a bare widget would build, made once per drag so the preview keeps
  one identity while the pointer moves from one side of the widget to the other. */
  let groupHolder: Widget | null = null

  /** Put a layout on screen up as a target, until whatever drew it goes away. */
  function register(registration: LayoutRegistration) {
    registered.set(registration.id, registration)
    onScopeDispose(() => {
      if (registered.get(registration.id) === registration) {
        registered.delete(registration.id)
      }
    })
  }

  function hold(chosen: WidgetPlacement | null) {
    placement = chosen

    if (dwell != null) {
      clearTimeout(dwell)
      dwell = null
    }

    opened = chosen == null
    const layout = chosen == null ? null : measured.find((entry) => entry.id === chosen.layout)

    // A flex layout opens at once, its widgets making room the way tabs do, since a bar of
    // widgets sized by their contents moves little and a line between them reads as a gap. A
    // group opens at once too, being drawn only while the pointer stays on the widget.
    if (layout?.geometry.arrange === 'flex' || chosen?.group != null) {
      opened = true
    }

    marker =
      opened || layout == null || chosen == null
        ? null
        : markerIn(layout.geometry, layout.width, chosen)

    if (!opened) {
      dwell = setTimeout(() => {
        opened = true
        marker = null
        dwell = null
      }, targetDwell)
    }
  }

  /** The layout drawn under a point, or the outermost one when the point is off all of them.

  Read from the page rather than from the measured boxes so a layout that its surroundings clip
  claims only the part of itself that is actually on screen. Everywhere else belongs to the
  outermost layout, which carries the margins letting a drop land just off the edge of a
  workspace.
  */
  function claimant(x: number, y: number): Claim | null {
    const outermost = measured[measured.length - 1] ?? null

    for (
      let element = document.elementFromPoint(x, y);
      element != null;
      element = element.parentElement
    ) {
      // Something standing for a layout elsewhere, such as a tab in a strip. Dropping onto it puts
      // the widget on that page, without having to carry it down into the page itself.
      const named = element.getAttribute('data-drop-layout')
      if (named != null) {
        const layout = measured.find((candidate) => candidate.id === named) ?? null
        return layout == null ? null : { layout, entire: true }
      }

      // Somewhere that handles a drag on its own terms, such as the empty room past the last
      // tab of a strip so no placement is offered there.
      if (element.hasAttribute('data-no-drop')) {
        return null
      }

      const layout = measured.find((candidate) => candidate.element === element) ?? null
      if (layout != null) {
        return { layout, entire: false }
      }
    }

    return outermost == null ? null : { layout: outermost, entire: false }
  }

  function reset() {
    if (dwell != null) {
      clearTimeout(dwell)
      dwell = null
    }

    measured = []
    origin = null
    begun = false
    active = false
    placement = null
    opened = false
    marker = null
    lift = null
    groupHolder = null
    liftedSizes.clear()
  }

  /** A drop onto a bare widget in the rows layout `layout`, grouping it with the bare widgets in
  hand, or null when the pointer is on no such widget.

  Read from the page rather than from measurements, since a row closes up behind a widget carried
  out of it and a group preview moves its widget aside to open room. A group already drawn holds
  the pointer anywhere on its section, the side following the widget's current place.
  */
  function groupAt(layout: MeasuredLayout, x: number, y: number): WidgetPlacement | null {
    const drag = workspace.drag
    if (
      drag == null ||
      drag.drop != null ||
      layout.geometry.arrange !== 'rows' ||
      !arrangeAccepts('flex', drag.widgets)
    ) {
      return null
    }

    const current = placement?.layout === layout.id ? placement : null
    const currentGroup = current?.group
    if (current != null && currentGroup != null) {
      const holder = document.querySelector(`[data-widget-id="${currentGroup.holder.id}"]`)
      const target = shownBy(
        holder?.querySelector(`[data-widget-id="${currentGroup.target}"]`) ?? null,
      )
      if (holder != null && target != null && isOn(holder.getBoundingClientRect(), x, y)) {
        return {
          ...current,
          group: { ...currentGroup, side: sideOf(target.getBoundingClientRect(), x) },
        }
      }
    }

    // The cell the pointer is in, so the room beside a bare widget groups with it as well as the
    // widget itself, the widget standing narrower than its cell.
    const cell = document.elementFromPoint(x, y)?.closest('[data-widget]') ?? null
    const card = cell?.querySelector('[data-widget-bare][data-widget-id]') ?? null
    const id = card?.getAttribute('data-widget-id') ?? null
    const shown = shownBy(card)
    if (
      cell == null ||
      card == null ||
      id == null ||
      shown == null ||
      card.closest('[data-widget]') !== cell ||
      cell.closest('[data-layout]') !== layout.element ||
      drag.widgets.some((widget) => widget.id === id)
    ) {
      return null
    }

    const bounds = shown.getBoundingClientRect()
    if (!isBeside(cell.getBoundingClientRect(), bounds, x, y)) {
      return null
    }

    groupHolder ??= createButtonBar([])
    return {
      layout: layout.id,
      row: 0,
      column: null,
      group: { target: id, side: sideOf(bounds, x), holder: groupHolder },
    }
  }

  /** Lift the widgets in hand when every one is bare, keeping a copy of each and its size. */
  function takeLift() {
    const drag = workspace.drag
    if (drag == null || drag.drop != null || origin == null) {
      return
    }

    // The pressed widget first, so its copy is the one held under the pointer.
    const ordered = [drag.widget, ...drag.widgets.filter((widget) => widget !== drag.widget)]
    const cards = ordered.map((widget) =>
      document.querySelector(`[data-widget-bare][data-widget-id="${widget.id}"]`),
    )
    const shown = cards.map((card) => card?.firstElementChild ?? null)
    if (shown.some((element) => element == null)) {
      return
    }

    const elements = shown as Element[]
    for (const [index, element] of elements.entries()) {
      const bounds = element.getBoundingClientRect()
      liftedSizes.set((ordered[index] as Widget).id, {
        width: cssPixels(bounds.width),
        height: cssPixels(bounds.height),
      })
    }

    const pressed = (elements[0] as Element).getBoundingClientRect()
    lift = {
      copies: elements.map(liftedCopy),
      grab: { x: cssPixels(origin.x - pressed.left), y: cssPixels(origin.y - pressed.top) },
    }
  }

  function begin(): boolean {
    begun = true
    shown.clear()

    if (!takeMeasurements()) {
      return false
    }

    takeLift()
    active = true

    return true
  }

  /** Measure again, for a layout that has come on screen since the drag began.

  Turning to another tab mid-drag mounts a layout that was never measured, and a drag aims only at
  what it measured. Everything else is standing exactly where it was so measuring the lot again is
  no less true than what was taken the first time.
  */
  function remeasure() {
    if (begun && workspace.drag != null) {
      takeMeasurements()
    }
  }

  function takeMeasurements(): boolean {
    const drag = workspace.drag
    if (drag == null) {
      return false
    }

    const held = new Set(drag.widgets.map((widget) => widget.id))

    // A carousel in hand carries its own slides with it, and those are no place to put it down.
    // Left out here rather than refused on release so nothing ever offers to take it.
    const carried = layoutsWithin(drag.widgets)

    // Only the layout the widgets are leaving closes up behind them. Every other one on screen
    // stays exactly where it is, so its measurements stand as they were taken.
    measured = [...registered.values()].flatMap((registration) => {
      const element = registration.element()
      if (element == null || carried.has(registration.id)) {
        return []
      }

      const rows = registration.rows()
      const holds = rows.some((row) => row.widgets.some((widget) => held.has(widget.id)))
      const drawn = measure(element)

      // What each row actually stands at, taken while it is still on screen. A row on a carousel
      // slide grows into whatever is left over or is squeezed to fit so the height it was given
      // and the height it has are two different numbers, and only one of them is visible.
      for (const [index, row] of rows.entries()) {
        const bounds = drawn[index]
        if (bounds != null) {
          shown.set(row.id, cssPixels(bounds.bottom - bounds.top))
        }
      }

      const geometry: LayoutGeometry =
        registration.arrange() === 'flex'
          ? { arrange: 'flex', items: itemsWithoutHeld(measureItems(element), rows, held) }
          : { arrange: 'rows', rows: holds ? withoutHeld(drawn, rows, held) : drawn }

      return [
        {
          id: registration.id,
          element,
          geometry,
          // In drawn pixels, like the geometry and the pointer it is compared with.
          width: drawnPixels(element.clientWidth),
          depth: depthOf(element),
        },
      ]
    })

    if (measured.length === 0) {
      return false
    }

    // Innermost first since a carousel slide sits inside the layout holding the carousel and is
    // the one being aimed at whenever the pointer is over it.
    measured.sort((one, other) => other.depth - one.depth)

    return true
  }

  function release() {
    const drag = workspace.drag
    if (drag != null) {
      if (drag.drop != null) {
        // An insertion drag carries widgets no layout holds, so letting go creates rather than
        // moves, and a press that never travelled selects nothing.
        drag.drop(active ? placement : null)
      } else if (active && placement != null) {
        workspace.moveWidgets(
          drag.widgets.map((widget) => widget.id),
          placement,
        )
      } else if (!active && drag.quiet !== true) {
        // A press that never travelled is a plain click, which narrows what is picked out to the
        // widget under it rather than leaving the rest of a selection standing. Named with the
        // layout it was pressed in, or picking one out inside a carousel slide would be read as
        // reaching back out into the workspace and let go of again on the way up.
        workspace.selectWidget(drag.widget.id, 'replace', drag.layout)
      }

      workspace.drag = null
    }

    if (clearOnRelease && !active) {
      workspace.clearSelection()
    }

    clearOnRelease = false
    reset()
  }

  function cancel() {
    hold(null)
    release()
  }

  // Where the press landed, taken before the widget's own handler decides whether it starts a
  // drag so the distance travelled is measured from the press rather than from the first move.
  useEventListener(window, 'pointerdown', (event: PointerEvent) => {
    origin = { x: event.clientX, y: event.clientY }

    // Pressing anywhere but a widget's header, outline, or padding lets go of what is picked out,
    // the way clicking off a selection does elsewhere. A press inside a widget is reaching for what
    // the widget shows rather than for the widget itself so it counts as pressing away from it.
    //
    // A held modifier is exempt since that press is being aimed at the selection rather than away
    // from it, as are overlays, where a menu or dialog is usually acting on what is picked out.
    const target = event.target as HTMLElement | null
    const card = target?.closest('[data-widget-id]')
    if (
      workspace.selection.length > 0 &&
      event.button === 0 &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      (card == null || !isOnWidgetFrame(event, card)) &&
      target?.closest('[data-dismissable-layer], [role="dialog"]') == null
    ) {
      // A press on a picked-out bare widget may start dragging the whole selection, so it lets go
      // only once the press ends as a click.
      const id = card?.hasAttribute('data-widget-bare') ? card.getAttribute('data-widget-id') : null
      if (id != null && workspace.isSelected(id)) {
        clearOnRelease = true
      } else {
        workspace.clearSelection()
      }
    }
  })

  useEventListener(window, 'pointermove', (event: PointerEvent) => {
    if (workspace.drag == null) {
      return
    }

    if (!active) {
      if (begun) {
        return
      }

      origin ??= { x: event.clientX, y: event.clientY }
      if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < activationDistance) {
        return
      }
      if (!begin()) {
        return
      }
    }

    // The layout actually drawn under the pointer claims it, asked of the page rather than
    // computed from boxes. A slide taller than its carousel has a box reaching over unrelated
    // workspace rows, and only the page knows where it was really clipped.
    const claim = claimant(event.clientX, event.clientY)

    // A flex layout takes only widgets sized by their contents, so it offers nothing to the rest.
    if (claim == null || !arrangeAccepts(claim.layout.geometry.arrange, workspace.drag.widgets)) {
      // Nothing under the pointer takes a drop so nothing is offered and whatever was drawn for
      // the last place goes away rather than standing there being wrong.
      if (dwell != null) {
        clearTimeout(dwell)
        dwell = null
      }

      placement = null
      opened = false
      marker = null
      return
    }

    const inside = claim.layout

    // A layout picked out whole takes the widget at the end of it, that being the only answer a
    // thing standing for a layout can give.
    if (claim.entire) {
      const ending = { layout: inside.id, ...endOf(inside.geometry) }
      if (!samePlacement(ending, placement)) {
        hold(ending)
      }

      return
    }

    // A bare widget dropped onto another bare widget groups the two, which takes precedence over
    // the row placements around it.
    const grouped = groupAt(inside, event.clientX, event.clientY)
    if (grouped != null) {
      if (!samePlacement(grouped, placement)) {
        hold(grouped)
      }

      return
    }

    // The box is read again each time so a page that scrolls under the pointer still places it
    // against the same measurements.
    const box = inside.element.getBoundingClientRect()
    const target = targetIn(
      inside.geometry,
      inside.width,
      event.clientX - box.left,
      event.clientY - box.top,
    )
    const resolved = target == null ? null : { layout: inside.id, ...target }

    // Held only when it names somewhere else. Every move resolves a target of its own so handing
    // one over that says what the last one said would rebuild the preview and set the rows moving
    // again on every frame the pointer travels, rather than once as it crosses into somewhere new.
    if (!samePlacement(resolved, placement)) {
      hold(resolved)
    }
  })

  useEventListener(window, 'pointerup', release)
  useEventListener(window, 'pointercancel', cancel)

  // A safety net for anything that gets as far as a press without the pointer events that follow
  // it, which would otherwise leave a widget stuck to the cursor.
  useEventListener(window, 'mouseup', release)

  // Escape backs out of whichever is in progress, a drag first and then the selection behind it.
  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (event.key !== 'Escape') {
      return
    }

    if (workspace.drag != null) {
      cancel()
    } else {
      workspace.clearSelection()
    }
  })

  const plan = $computed(() => {
    const drag = workspace.drag
    if (!active || drag == null) {
      return null
    }

    const layouts = new Map(workspace.layouts.map((layout) => [layout.id, layout.rows]))
    if (drag.drop != null) {
      return planWidgetsInsert(layouts, drag.widgets, opened ? placement : null)
    }

    return planWidgetsMove(
      layouts,
      drag.widgets.map((widget) => widget.id),
      opened ? placement : null,
      shown,
    )
  })

  return reactive({
    register,
    remeasure,

    /** Whether a press has travelled far enough to be a drag. */
    active: computed(() => active),

    /** Where the held widget would land, or null while it is over nowhere in particular. */
    placement: computed(() => placement),

    /** The rows each layout the drop touches would settle on, to draw in place of its own. */
    plan: computed(() => plan),

    /** The line saying where the widget lands, until the layout opens for it. Layout-relative. */
    marker: computed(() => marker),

    /** The bare widgets in hand, drawn under the pointer as themselves, or null for any other. */
    lift: computed(() => lift),

    /** How large the lifted widget with `widgetId` stood, for the room left where it lands. */
    liftedSize: (widgetId: string) => liftedSizes.get(widgetId) ?? null,

    /** How tall the row with `rowId` stood when the drag began, if it was on screen. A row sized
    to its contents is held there for the drag, or it would shrink as widgets leave it and every
    drop target measured below it would drift. */
    shownHeight: (rowId: string) => shown.get(rowId) ?? null,
  })
}

/** Start a workspace's drag handling, and hand it to every layout drawn under this one. */
export function provideWidgetDrop(workspace: WorkspaceContext): WidgetDrop {
  const drop = createWidgetDrop(workspace)
  provide(widgetDropInjectionKey, drop)

  return drop
}

export function useWidgetDrop(): WidgetDrop {
  const drop = inject(widgetDropInjectionKey)
  if (drop == null) {
    throw new Error('Widget drop context not found.')
  }

  return drop
}

import { useEventListener } from '@vueuse/core'
import { nextTick } from 'vue'

import { cssPixels } from '@/zoom'

/** Pointer-driven reordering, the way browser tabs behave.

The held item tracks the pointer, its neighbours slide aside as it passes their midpoints, and it
settles into the gap when released. Positions are measured once when the drag begins and every
offset is derived from those, so nothing depends on layout that is mid-animation.

The same behavior serves a horizontal tab strip and a vertical list, which is why the axis is a
parameter rather than two implementations that drift apart.
*/
export type ReorderAxis = 'horizontal' | 'vertical'

/** Where an item stood along the axis when the drag began. */
export type ReorderPlacement = { start: number; size: number }

type Drag = {
  index: number
  pointerId: number
  origin: number
  placements: ReorderPlacement[]
  moved: boolean
  /** Where the list was scrolled to when the drag began, which every offset is measured against. */
  originScroll: number
  /** Where the pointer was last seen, so the edge scroll can carry on without it moving. */
  pointer: number
  /** The element the handlers sit on, which takes the pointer once the press becomes a drag. */
  capture: HTMLElement
}

const dragThreshold = 4
const settleDuration = 140

// How near the end of a scrolling list the pointer has to be for the list to start travelling.
const edgeZone = 56

// How far the list travels each millisecond with the pointer right at the edge, and the least it
// creeps anywhere inside the zone. In between it eases between the two, so resting just inside
// nudges the list along and pushing to the very edge sends it.
const edgeSpeed = 2.2
const edgeCrawl = 0.05

// The longest stretch of time the list will cover in one go. Anything longer than this is the page
// having been left alone rather than the list running slowly, and carrying that whole distance
// over would fling it the moment the page came back.
const longestStep = 32

export function usePointerReorder(options: {
  axis: ReorderAxis
  /** Elements being reordered, in their current visual order. */
  elements: () => HTMLElement[]
  onReorder: (from: number, to: number) => void

  /** Offer the release to somewhere outside this list, before it is treated as a reorder.

  Returning true means the drop belonged elsewhere, so nothing here is reordered and the held item
  simply lets go. The pointer is captured by the row being dragged, so this is called wherever on
  the page the release happens, and `event` carries the coordinates to test against.

  It is called before the held item settles, so a handler is free to open a dialog rather than
  leaving a row hanging under a modal.
  */
  onDrop?: (index: number, event: PointerEvent) => boolean

  /** The box the items scroll inside, for a list longer than the room it has.

  Held near either end it travels, so an item can be taken further than the visible stretch of the
  list. Without one the list is taken to show everything it holds.
  */
  scroller?: () => HTMLElement | null
}) {
  const horizontal = $computed(() => options.axis === 'horizontal')

  let drag = $ref<Drag | null>(null)
  let offset = $ref(0)
  let target = $ref(0)
  let settling = $ref(false)
  let swapping = $ref(false)
  let suppressClick = false
  let travelling: number | null = null
  let lastTravel = 0

  function scrollOf(): number {
    const element = options.scroller?.()
    if (element == null) {
      return 0
    }

    return horizontal ? element.scrollLeft : element.scrollTop
  }

  function measure(element: HTMLElement): ReorderPlacement {
    const box = element.getBoundingClientRect()

    if (horizontal) {
      return { start: box.left, size: box.width }
    }

    return { start: box.top, size: box.height }
  }

  function coordinate(event: PointerEvent): number {
    return horizontal ? event.clientX : event.clientY
  }

  function onPointerDown(index: number, event: PointerEvent) {
    suppressClick = false

    // A drag should only ever start from a plain left press.
    if (event.button !== 0) {
      return
    }

    const elements = options.elements()

    // An item's own buttons own their presses, so a tab is not dragged by its close button. The
    // item itself is exempt, since a carousel dot is a button and is the very thing being dragged.
    const pressed = (event.target as HTMLElement).closest('button')
    if (pressed != null && pressed !== elements[index]) {
      return
    }

    const placements = elements.map(measure)
    if (placements.length === 0) {
      return
    }

    drag = {
      index,
      pointerId: event.pointerId,
      origin: coordinate(event),
      placements,
      moved: false,
      originScroll: scrollOf(),
      pointer: coordinate(event),
      capture: event.currentTarget as HTMLElement,
    }
    offset = 0
    target = index

    document.body.classList.add('reordering')
    lastTravel = performance.now()
    travelling = requestAnimationFrame(travel)
  }

  /** Carry the list along while the pointer rests near either end of it.

  The pointer can stop moving and still be asking for more, so this runs on its own rather than off
  pointer events, and stops the moment the list can go no further.
  */
  function travel(now: number) {
    const elapsed = Math.min(now - lastTravel, longestStep)
    lastTravel = now
    travelling = requestAnimationFrame(travel)

    const element = options.scroller?.()
    if (drag == null || !drag.moved || element == null) {
      return
    }

    const box = element.getBoundingClientRect()
    const near = horizontal ? box.left : box.top
    const far = horizontal ? box.right : box.bottom

    // How far into the zone the pointer has pushed, from nothing at its inner boundary to all of
    // it at the edge. Squaring that keeps the first part of the zone gentle and saves the speed
    // for the last few pixels, so the list is easy to nudge and still quick to send.
    let depth = 0
    let direction = 0
    if (drag.pointer < near + edgeZone) {
      depth = (near + edgeZone - drag.pointer) / edgeZone
      direction = -1
    } else if (drag.pointer > far - edgeZone) {
      depth = (drag.pointer - (far - edgeZone)) / edgeZone
      direction = 1
    }

    if (direction === 0) {
      return
    }

    const eased = Math.min(depth, 1) ** 2
    const step = direction * Math.max(edgeCrawl, eased * edgeSpeed) * elapsed

    if (horizontal) {
      element.scrollLeft += step
    } else {
      element.scrollTop += step
    }

    apply()
  }

  /** Place the held item and work out where it would land, from wherever the pointer last was.

  Taken from the list's scroll as well as the pointer, since a list travelling under a still
  pointer moves the item along just as surely as the pointer does.
  */
  function apply() {
    if (drag == null) {
      return
    }

    const delta = drag.pointer - drag.origin + (scrollOf() - drag.originScroll)
    offset = delta
    target = resolveTarget(delta)
  }

  function onPointerMove(event: PointerEvent) {
    if (drag == null || event.pointerId !== drag.pointerId || settling) {
      return
    }

    drag.pointer = coordinate(event)

    const delta = drag.pointer - drag.origin + (scrollOf() - drag.originScroll)
    if (!drag.moved && Math.abs(delta) < dragThreshold) {
      return
    }

    // The pointer is only captured once the press has become a drag. Captured at the press, the
    // browser retargets the click that follows release onto the capturing element, which silences
    // the click of anything the handlers merely wrap rather than sit on, a button in a bar most
    // of all.
    if (!drag.moved) {
      drag.capture.setPointerCapture(drag.pointerId)
    }

    drag.moved = true
    apply()
  }

  /** Return the index the held item would land on, given how far it has travelled. */
  function resolveTarget(delta: number): number {
    return drag == null ? 0 : reorderLanding(drag.placements, drag.index, delta)
  }

  /** Return how far an item slides aside to open the gap the held one is heading for. */
  function shiftFor(index: number): number {
    if (drag == null || index === drag.index) {
      return 0
    }

    const size = (drag.placements[drag.index] as ReorderPlacement).size
    if (drag.index < target && index > drag.index && index <= target) {
      return -size
    }
    if (drag.index > target && index >= target && index < drag.index) {
      return size
    }

    return 0
  }

  /** Return where the held item comes to rest, which is the near edge of the gap it opened. */
  function settledOffset(): number {
    if (drag == null) {
      return 0
    }

    const { index, placements } = drag
    const held = placements[index] as ReorderPlacement
    if (target > index) {
      const landing = placements[target] as ReorderPlacement
      return landing.start + landing.size - (held.start + held.size)
    }
    if (target < index) {
      return (placements[target] as ReorderPlacement).start - held.start
    }

    return 0
  }

  function styleFor(index: number) {
    if (drag == null) {
      return undefined
    }

    const distance = index === drag.index ? (settling ? settledOffset() : offset) : shiftFor(index)
    // Measured in drawn pixels and moved in CSS ones.
    const shift = cssPixels(distance)
    const translate = horizontal ? `translateX(${shift}px)` : `translateY(${shift}px)`
    return { transform: translate }
  }

  async function onPointerUp(event: PointerEvent) {
    // The window backs the row's own handler up, so one release can arrive here twice and the
    // settle already underway is the first call handling it.
    if (drag == null || event.pointerId !== drag.pointerId || settling) {
      return
    }

    if (travelling != null) {
      cancelAnimationFrame(travelling)
      travelling = null
    }

    document.body.classList.remove('reordering')

    if (!drag.moved) {
      drag = null
      return
    }

    // Somewhere else may claim the release, in which case this list lets go without reordering and
    // without the settle animation, since the row is about to be gone or spoken for.
    if (options.onDrop?.(drag.index, event) === true) {
      suppressClick = true
      drag = null
      offset = 0
      return
    }

    const from = drag.index
    const to = target

    // Let the held item travel into its gap before the list reorders underneath it, otherwise it
    // jumps the remaining distance the instant the transform is dropped.
    suppressClick = true
    settling = true
    await new Promise((resolve) => setTimeout(resolve, settleDuration))

    // Dropping the offsets and reordering the list happen in the same frame, and the items that
    // slid aside are already standing where the new order puts them. Animating that frame would
    // replay the slide they just finished, so transitions are off across the swap and restored
    // after the browser has painted it.
    settling = false
    swapping = true
    drag = null
    offset = 0

    if (to !== from) {
      options.onReorder(from, to)
    }

    await nextTick()
    requestAnimationFrame(() => requestAnimationFrame(() => (swapping = false)))
  }

  /** Whether the click that follows a drag should be swallowed, so releasing does not also
  activate whatever was being dragged.
  */
  function consumeClick(): boolean {
    if (suppressClick) {
      suppressClick = false
      return true
    }

    return false
  }

  /** Let go without reordering, for a release the row itself never hears about. */
  function abandon() {
    if (drag == null) {
      return
    }

    if (travelling != null) {
      cancelAnimationFrame(travelling)
      travelling = null
    }

    document.body.classList.remove('reordering')
    suppressClick = drag.moved
    drag = null
    offset = 0
    settling = false
  }

  // The row's own handlers rely on pointer capture, and a capture can be lost, so the window
  // backs them up and anything that still slips through lets go rather than sticking to a
  // pointer that is gone.
  useEventListener(window, 'pointerup', onPointerUp)
  useEventListener(window, 'pointercancel', abandon)
  useEventListener(window, 'blur', abandon)

  return {
    /** The listeners an item binds with `v-on`, keyed by event name as that syntax expects. */
    handlers: (index: number) => ({
      pointerdown: (event: PointerEvent) => onPointerDown(index, event),
      pointermove: onPointerMove,
      pointerup: onPointerUp,
      pointercancel: abandon,
    }),
    styleFor,
    consumeClick,
    isHeld: (index: number) => drag?.index === index,
    isGrabbed: (index: number) => drag?.index === index && !settling,
    get isDragging() {
      return drag != null
    },
    /** Whether a held item has actually travelled, which is when drop targets are worth
    showing. A press that never moves never was a drag. */
    get isMoving() {
      return drag?.moved === true
    },
    get isSwapping() {
      return swapping
    },
  }
}

/** Return where the item at `index` lands after travelling `delta` across `placements`.

An item passes a neighbor once its leading edge covers that neighbor's midpoint, the way browser
tabs swap. Measuring from the edge rather than the held item's center makes the swap point the
same whatever the two sizes are, so a wide tab passes a narrow one as readily as the reverse.
*/
export function reorderLanding(placements: ReorderPlacement[], index: number, delta: number) {
  const held = placements[index]
  if (held == null) {
    return index
  }

  const start = held.start + delta
  const end = start + held.size
  // Every index the loops pass is in range, so a missing placement never decides anything.
  const middle = (at: number) => {
    const placement = placements[at]
    return placement == null ? Number.NaN : placement.start + placement.size / 2
  }

  let landing = index
  while (landing < placements.length - 1 && end > middle(landing + 1)) {
    landing++
  }
  if (landing === index) {
    while (landing > 0 && start < middle(landing - 1)) {
      landing--
    }
  }

  return landing
}

/** Move an item from one index to another, returning a new array. */
export function moved<T>(items: T[], from: number, to: number): T[] {
  const result = [...items]
  const [item] = result.splice(from, 1)
  result.splice(to, 0, item as T)
  return result
}

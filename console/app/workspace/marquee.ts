import { useEventListener } from '@vueuse/core'
import type { MaybeRefOrGetter } from 'vue'
import { toValue } from 'vue'

/** A box in client coordinates. */
export type MarqueeBox = { left: number; top: number; width: number; height: number }

/** How far the pointer travels before a press on empty space becomes a selection box, so a plain
click still lets go of the selection. */
const marqueeThreshold = 4

/** What a press can land on that does something of its own, which a selection box never starts
from. */
const interactive =
  'button, a, input, textarea, select, label, [contenteditable], [role="separator"], [data-no-drop]'

/** Whether `target` is empty space in a layout: between or around widgets, or inside a container
widget's page around the widgets it holds. A widget's frame and content are not. */
function isEmptySpace(target: Element): boolean {
  if (target.closest(interactive) != null) {
    return false
  }

  const card = target.closest('[data-widget-id]')
  const layout = target.closest('[data-layout]')

  return card == null || (layout != null && card.contains(layout))
}

function intersects(box: MarqueeBox, bounds: DOMRect): boolean {
  return (
    bounds.width > 0 &&
    bounds.left < box.left + box.width &&
    bounds.right > box.left &&
    bounds.top < box.top + box.height &&
    bounds.bottom > box.top
  )
}

function encloses(box: MarqueeBox, bounds: DOMRect): boolean {
  return (
    bounds.width > 0 &&
    bounds.left >= box.left &&
    bounds.right <= box.left + box.width &&
    bounds.top >= box.top &&
    bounds.bottom <= box.top + box.height
  )
}

/** The widgets under `scope` that `box` touches. A widget holding others counts only when the box
encloses it, since a box drawn inside a section always touches the section itself. Hidden pages
measure zero and are never touched. Reads every widget's bounds, once per pointer move. */
function touchedWidgets(scope: Element, box: MarqueeBox): string[] {
  return [...scope.querySelectorAll<HTMLElement>('[data-widget-id]')]
    .filter((card) => {
      const bounds = card.getBoundingClientRect()
      const holds = card.querySelector('[data-widget-id]') != null

      return holds ? encloses(box, bounds) : intersects(box, bounds)
    })
    .map((card) => card.dataset.widgetId)
    .filter((id) => id != null)
}

/** A selection box drawn by dragging from empty space in a workspace, anywhere in it, a
container's page included. Widgets it touches are selected as it grows. Shift, Command or Control
adds them to what was already selected, and Escape puts the selection back.

Returns the box being drawn, or null. */
export function useWidgetMarquee(
  scope: MaybeRefOrGetter<HTMLElement | null>,
  options: {
    enabled: () => boolean
    selection: () => readonly string[]
    select: (ids: string[]) => void
  },
) {
  let start = $ref<{ x: number; y: number } | null>(null)
  let box = $ref<MarqueeBox | null>(null)
  let kept: readonly string[] = []

  function stop() {
    start = null
    box = null
    document.documentElement.style.removeProperty('user-select')
  }

  useEventListener(window, 'pointerdown', (event: PointerEvent) => {
    const element = toValue(scope)
    const target = event.target
    if (
      event.button !== 0 ||
      element == null ||
      !(target instanceof Element) ||
      !element.contains(target) ||
      !options.enabled() ||
      !isEmptySpace(target)
    ) {
      return
    }

    start = { x: event.clientX, y: event.clientY }
    kept = event.shiftKey || event.metaKey || event.ctrlKey ? [...options.selection()] : []
  })

  useEventListener(window, 'pointermove', (event: PointerEvent) => {
    const element = toValue(scope)
    if (start == null || element == null) {
      return
    }

    if (box == null) {
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < marqueeThreshold) {
        return
      }

      // The drag draws a box, so it must not also highlight the text it passes over.
      document.documentElement.style.setProperty('user-select', 'none')
      document.getSelection()?.removeAllRanges()
    }

    box = {
      left: Math.min(start.x, event.clientX),
      top: Math.min(start.y, event.clientY),
      width: Math.abs(event.clientX - start.x),
      height: Math.abs(event.clientY - start.y),
    }

    const touched = touchedWidgets(element, box)
    options.select([...kept, ...touched.filter((id) => !kept.includes(id))])
  })

  useEventListener(window, 'pointerup', stop)
  useEventListener(window, 'pointercancel', stop)
  useEventListener(window, 'keydown', (event: KeyboardEvent) => {
    if (event.key === 'Escape' && box != null) {
      options.select([...kept])
      stop()
    }
  })

  return $$(box)
}

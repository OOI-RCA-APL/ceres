import { useEventListener } from '@vueuse/core'
import { debounce } from 'lodash-es'
import { type MaybeRefOrGetter, toValue, watch } from 'vue'

import { usePersisted } from '@/persistence'

// Enough to cover every workspace anyone keeps open, without letting a long-lived browser profile
// accumulate a position for everything ever visited. The oldest are dropped first.
const positionLimit = 100

// How long to keep trying to restore. A workspace loads its data and lays out its widgets after
// the switch, and widgets that stream their rows keep growing for a while after that so the
// element is too short to scroll all the way back for some time. Giving up eventually is what
// stops it jumping once the user has started reading somewhere else.
const restoreTimeout = 3000

/** Remember an element's scroll position for each key, and restore it when a key comes back.

`key` names whatever the element is switched between, such as the workspace a canvas shows, and
a null key is nothing to remember. The position is restored once the new content is tall enough
to hold it, which is not the same frame the key changes on.

Positions are only put back on a switch. Arriving is a different act from switching, and content
that has just been navigated to starts at the top.

Positions are kept per device since where you were a moment ago belongs to this browser rather
than to the account.
*/
export function useScrollMemory(
  element: MaybeRefOrGetter<HTMLElement | null>,
  key: MaybeRefOrGetter<string | null>,
) {
  const state = usePersisted({
    schema: ({ object, record, string, number }) =>
      object({ positions: record(string(), number()).default({}) }),
    methods: [{ type: 'local-storage', key: ['workspace-canvas-scroll'] }],
  })

  let restoring: string | null = null

  function remember(target: string, position: number) {
    // Rewriting the entry moves it to the end so the eviction below drops the least recently
    // used.
    const kept = Object.entries(state.positions).filter(([current]) => current !== target)
    const entries = [...kept, [target, position] as const]

    state.positions = Object.fromEntries(entries.slice(-positionLimit))
  }

  function restore(target: string) {
    const position = state.positions[target] ?? 0
    const deadline = performance.now() + restoreTimeout
    restoring = target

    function attempt() {
      // Another switch has started, and it owns the scroll position now.
      const scroller = toValue(element)
      if (restoring !== target || scroller == null) {
        return
      }

      // Scroll as far as the content currently reaches on every attempt rather than waiting for
      // it to grow all the way, so content that never gets tall enough still lands as close as
      // it can.
      const reachable = Math.max(0, scroller.scrollHeight - scroller.clientHeight)
      scroller.scrollTop = Math.min(position, reachable)

      if (reachable >= position || performance.now() >= deadline) {
        restoring = null
        return
      }

      requestAnimationFrame(attempt)
    }

    requestAnimationFrame(attempt)
  }

  // Content that cannot scroll has no position worth keeping. Recording a zero from it would wipe
  // where the user actually was, which is the state content is in while it is still arriving.
  function measurable(): HTMLElement | null {
    const scroller = toValue(element)
    return scroller != null && scroller.scrollHeight - scroller.clientHeight > 0 ? scroller : null
  }

  // Run before the DOM updates, so the leaving key's position is read off its own content.
  watch(
    () => toValue(key),
    (next, previous) => {
      // Arriving is not a switch, whether the key was unset or merely absent.
      if (previous == null) {
        return
      }

      const scroller = measurable()
      if (scroller != null) {
        remember(previous, scroller.scrollTop)
      }

      if (next == null) {
        restoring = null
        return
      }

      restore(next)
    },
    { immediate: true },
  )

  // Recorded as the element scrolls rather than only when a key is left because a reload or a
  // closed browser never gets to leave. Skipped while a restore is still working, which would
  // otherwise record the top of content that has not grown yet.
  const record = debounce(() => {
    const current = toValue(key)
    const scroller = measurable()
    if (current != null && restoring == null && scroller != null) {
      remember(current, scroller.scrollTop)
    }
  }, 200)

  useEventListener(element, 'scroll', record, { passive: true })
}

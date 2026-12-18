import type { DropdownMenuItem } from '@nuxt/ui'
import { inject, provide, shallowRef } from 'vue'

import { widgetMenuInjectionKey } from '@/symbols'

/** What a widget's content offers its context menu for the spot right-clicked. */
export type WidgetMenuOffer = {
  /** Show `items` at the top of the context menu about to open. */
  offer(items: DropdownMenuItem[]): void
}

/** The items a widget's content offered for the latest right click, for its context menu.

The card calls `clear` as the right click starts, in the capture phase, and the content offers from
its own `contextmenu` handler as the event bubbles back up, before the menu opens on it.
*/
export function provideWidgetMenu() {
  const offered = shallowRef<DropdownMenuItem[]>([])
  provide(widgetMenuInjectionKey, {
    offer(items) {
      offered.value = items
    },
  })
  return {
    offered,
    clear() {
      offered.value = []
    },
  }
}

/** The enclosing widget's menu, `null` outside a workspace widget such as on a component page. */
export function useWidgetMenu(): WidgetMenuOffer | null {
  return inject(widgetMenuInjectionKey, null)
}

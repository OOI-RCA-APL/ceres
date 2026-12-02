import type { BreadcrumbItem } from '@nuxt/ui'
import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'

/** The trail of the page on screen, which the application bar draws after the project. */
export type PageTrail = { owner: symbol; items: BreadcrumbItem[] }

export const usePageBar = defineStore('page-bar', () => {
  const trail = shallowRef<PageTrail | null>(null)

  return {
    items: computed(() => trail.value?.items ?? []),

    /** Shows `items` for `owner`, the page that set them. */
    show(owner: symbol, items: BreadcrumbItem[]) {
      trail.value = { owner, items }
    },

    // A page leaving after the next one arrived must not clear the next one's trail, so only the
    // owner of the trail on screen can clear it.
    clear(owner: symbol) {
      if (trail.value?.owner === owner) {
        trail.value = null
      }
    },
  }
})

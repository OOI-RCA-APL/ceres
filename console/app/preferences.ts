import { defineStore } from 'pinia'
import { computed, watch, watchEffect } from 'vue'
import * as z from 'zod'

import { useAuth } from '@/api/auth'
import { useUserVariables } from '@/api/user-variables'
import icons from '@/icons'
import { usePersisted } from '@/persistence'
import type { StatisticsSpan } from '@/statistics-span'
import { duration } from '@/time'

/** A color mode a user may choose. */
export type PreferredColorMode = 'system' | 'light' | 'dark'

/** The color modes in the order every chooser lists them. */
export const colorModeOptions: { label: string; value: PreferredColorMode; icon: string }[] = [
  { label: 'System', value: 'system', icon: icons.systemMode },
  { label: 'Light', value: 'light', icon: icons.lightMode },
  { label: 'Dark', value: 'dark', icon: icons.darkMode },
]

export const usePreferences = defineStore('preferences', () => {
  const state = usePersisted({
    schema: (zod) =>
      zod.object({
        colorMode: zod.enum(['system', 'light', 'dark']).default('dark'),
        isDeveloperModeEnabled: zod.boolean().default(false),
        // Whether the last workspace this user created was private, which the create dialog opens
        // on. Someone who works in private workspaces keeps getting private ones without saying so
        // every time.
        wasLastWorkspacePrivate: zod.boolean().default(false),
        // Whether committing a private workspace asks first. A shared one always asks, since the
        // commit reaches everyone who can see it.
        isPrivateCommitConfirmationEnabled: zod.boolean().default(true),
        statisticsDuration: zod.number().default(60 * 30),
        // Shared by the Engine page and every component's statistics, so comparing them needs one
        // choice.
        statisticsSpan: zod.enum(['hour', 'day', 'week', 'month', 'year']).default('day'),
        zoom: zod.number().min(0.5).max(2).default(1),
      }),
    methods: [{ type: 'local-storage', key: ['store', 'preferences'] }],
  })

  const colorMode = useColorMode()
  watchEffect(() => {
    colorMode.preference = state.colorMode
  })

  // On the root, so the whole console scales the way the browser's own zoom would, and remembered
  // here rather than per site by the browser.
  watchEffect(() => {
    const root = document.documentElement
    root.style.zoom = String(state.zoom)
    root.style.setProperty('--console-zoom', String(state.zoom))
  })

  // Preferences that follow the user to every browser, one variable each so changing one never
  // rewrites another. The local copy answers until the engine's arrives, and stays the answer for
  // someone signed out.
  const auth = useAuth()
  const variables = useUserVariables()
  const synced = {
    isPrivateCommitConfirmationEnabled: {
      name: 'console/preferences/confirm-private-commits',
      model: z.boolean(),
    },
    statisticsDuration: { name: 'console/preferences/statistics-duration', model: z.number() },
  } as const

  watch(
    () => auth.user?.id,
    async (userId) => {
      if (userId == null) {
        return
      }

      const confirming = synced.isPrivateCommitConfirmationEnabled
      const statistics = synced.statisticsDuration
      const [isConfirming, seconds] = await Promise.all([
        variables.get(confirming.name, confirming.model),
        variables.get(statistics.name, statistics.model),
      ])
      if (isConfirming != null) {
        state.isPrivateCommitConfirmationEnabled = isConfirming
      }

      if (seconds != null) {
        state.statisticsDuration = seconds
      }
    },
    { immediate: true },
  )

  function share<Key extends keyof typeof synced>(key: Key, value: (typeof state)[Key]) {
    state[key] = value
    void variables.update(synced[key].name, synced[key].model, () => value)
  }

  return {
    /** The color mode chosen, `system` following the operating system's. */
    colorMode: computed({
      get: (): PreferredColorMode => state.colorMode,
      set: (value: PreferredColorMode) => (state.colorMode = value),
    }),
    /** Whether the console shows dark now, the system's choice resolved. */
    isDark: computed(() => colorMode.value === 'dark'),
    isDeveloperModeEnabled: computed({
      get: () => state.isDeveloperModeEnabled,
      set: (value) => (state.isDeveloperModeEnabled = value),
    }),
    wasLastWorkspacePrivate: computed({
      get: () => state.wasLastWorkspacePrivate,
      set: (value) => (state.wasLastWorkspacePrivate = value),
    }),
    isPrivateCommitConfirmationEnabled: computed({
      get: () => state.isPrivateCommitConfirmationEnabled,
      set: (value) => share('isPrivateCommitConfirmationEnabled', value),
    }),
    /** How large the console draws, 1 for its natural size. */
    zoom: computed({
      get: () => state.zoom,
      set: (value: number) => (state.zoom = value),
    }),
    statisticsDuration: computed({
      get: () => duration(state.statisticsDuration, 'seconds'),
      set: (value) => share('statisticsDuration', value.asSeconds()),
    }),
    /** How much recent history the Engine page and component statistics show. */
    statisticsSpan: computed({
      get: (): StatisticsSpan => state.statisticsSpan,
      set: (value: StatisticsSpan) => (state.statisticsSpan = value),
    }),
  }
})

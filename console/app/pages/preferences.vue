<script lang="ts" setup>
import { computed } from 'vue'

import type { PreferredColorMode } from '@/preferences'
import { usePreferences } from '@/preferences'
import { displayDuration, duration } from '@/time'

const preferences = usePreferences()

const colorModeItems: { label: string; value: PreferredColorMode }[] = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
]

const zoomItems = [0.8, 0.9, 1, 1.1, 1.25, 1.5].map((zoom) => ({
  label: `${Math.round(zoom * 100)}%`,
  value: zoom,
}))
const isDevelopment = import.meta.dev

// Carried as seconds because the select matches an item by value, and two `Duration` objects
// built from the same length are never the same object.
const statisticsDurationItems = [60, 5 * 60, 30 * 60, 3600, 12 * 3600, 86400].map((seconds) => ({
  label: displayDuration(duration(seconds, 'seconds')),
  value: seconds,
}))

const statisticsSeconds = computed({
  get: () => preferences.statisticsDuration.asSeconds(),
  set: (seconds: number) => (preferences.statisticsDuration = duration(seconds, 'seconds')),
})
</script>

<template>
  <c-card-page title="Preferences">
    <template #sections>
      <c-card-page-section title="Theme">
        <c-preference-row
          description="System follows the operating system's light or dark setting."
          label="Color Mode"
        >
          <c-select
            v-model="preferences.colorMode"
            aria-label="Color Mode"
            class="w-32"
            :items="colorModeItems"
          />
        </c-preference-row>
        <c-preference-row description="How large the console draws in this browser." label="Zoom">
          <c-select v-model="preferences.zoom" aria-label="Zoom" class="w-32" :items="zoomItems" />
        </c-preference-row>
      </c-card-page-section>

      <c-card-page-section title="Workspaces">
        <c-preference-row
          description="Ask before committing changes to a private workspace. Shared workspaces always ask, since everyone with access sees the commit."
          label="Confirm Private Commits"
        >
          <c-switch
            v-model="preferences.isPrivateCommitConfirmationEnabled"
            aria-label="Confirm Private Commits"
          />
        </c-preference-row>
      </c-card-page-section>

      <c-card-page-section title="Statistics">
        <c-preference-row
          description="The time over which statistics, like alert counts, are calculated."
          label="Duration"
        >
          <c-select
            v-model="statisticsSeconds"
            aria-label="Statistics Duration"
            class="w-32"
            :items="statisticsDurationItems"
          />
        </c-preference-row>
      </c-card-page-section>

      <c-card-page-section v-if="isDevelopment" title="Development">
        <c-preference-row
          description="Show the developer tools at the foot of the drawer."
          label="Developer Mode"
        >
          <c-switch v-model="preferences.isDeveloperModeEnabled" aria-label="Developer Mode" />
        </c-preference-row>
      </c-card-page-section>
    </template>
  </c-card-page>
</template>

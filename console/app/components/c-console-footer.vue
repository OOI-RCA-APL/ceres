<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'

import icons from '@/icons'
import { type PreferredColorMode, usePreferences } from '@/preferences'
import { useTime } from '@/time'

const preferences = usePreferences()
const time = useTime()

// The browser names the reader's own zone, which dayjs cannot without the timezone plugin.
const localFormat = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
})

const localTime = $computed(() => localFormat.format(time.now.toDate()))

const colorModes: { label: string; value: PreferredColorMode }[] = [
  { label: 'System', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
]

const colorModeItems = $computed((): DropdownMenuItem[] =>
  colorModes.map(({ label, value }) => ({
    label,
    type: 'checkbox',
    checked: preferences.colorMode === value,
    onSelect: () => (preferences.colorMode = value),
  })),
)
</script>

<template>
  <footer
    class="border-default bg-shell text-muted flex h-(--console-footer-height) items-center justify-end gap-3 border-t px-2 text-2xs"
  >
    <span class="hidden tabular-nums sm:inline">{{ localTime }}</span>
    <span class="tabular-nums">{{ time.now.format('H:mm') }} UTC</span>
    <c-dropdown-menu :content="{ side: 'top', align: 'end' }" :items="colorModeItems">
      <!-- Shows the mode in effect, which under "System" is the operating system's. -->
      <button
        aria-label="Color Mode"
        class="hover:text-highlighted flex cursor-pointer items-center"
        type="button"
      >
        <c-icon class="size-3.5" :name="preferences.isDark ? icons.darkMode : icons.lightMode" />
      </button>
    </c-dropdown-menu>
  </footer>
</template>

<script lang="ts" setup>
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

type ColorModeStep = { label: string; icon: string; next: PreferredColorMode }

const colorModeSteps: Record<PreferredColorMode, ColorModeStep> = {
  system: { label: 'System', icon: icons.systemMode, next: 'light' },
  light: { label: 'Light', icon: icons.lightMode, next: 'dark' },
  dark: { label: 'Dark', icon: icons.darkMode, next: 'system' },
}

const colorMode = $computed(() => colorModeSteps[preferences.colorMode])
</script>

<template>
  <footer
    class="border-default bg-shell text-muted flex h-(--console-footer-height) items-center justify-end gap-3 border-t px-2 text-2xs"
  >
    <span class="hidden tabular-nums sm:inline">{{ localTime }}</span>
    <span class="tabular-nums">{{ time.now.format('H:mm') }} UTC</span>
    <c-tooltip :text="`Color Mode: ${colorMode.label}`">
      <button
        :aria-label="`Color Mode: ${colorMode.label}`"
        class="hover:text-highlighted flex cursor-pointer items-center"
        type="button"
        @click="preferences.colorMode = colorMode.next"
      >
        <c-icon class="size-3.5" :name="colorMode.icon" />
      </button>
    </c-tooltip>
  </footer>
</template>

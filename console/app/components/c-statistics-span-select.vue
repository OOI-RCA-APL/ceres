<script lang="ts" setup>
import { usePreferences } from '@/preferences'
import { type StatisticsSpan, statisticsSpanNames, statisticsSpans } from '@/statistics-span'

/** A span of its own, such as a table widget's. Unbound, the select sets the page preference. */
const own = defineModel<StatisticsSpan>()

const preferences = usePreferences()

const span = $computed({
  get: () => own.value ?? preferences.statisticsSpan,
  set: (value) => {
    if (own.value === undefined) {
      preferences.statisticsSpan = value
    } else {
      own.value = value
    }
  },
})

const items = statisticsSpanNames.map((value) => ({ label: statisticsSpans[value].label, value }))
</script>

<!-- Unbound, every statistic on a page follows this one choice, which the console remembers
across pages. -->
<template>
  <c-select-menu
    v-model="span"
    aria-label="Statistics Span"
    :items
    :search-input="false"
    size="xs"
    value-key="value"
    variant="ghost"
  />
</template>

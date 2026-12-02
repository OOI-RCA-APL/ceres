<script lang="ts" setup>
import { usePreferences } from '@/preferences'
import { statisticsSpanNames, statisticsSpans } from '@/statistics-span'

const preferences = usePreferences()

const items = statisticsSpanNames.map((value) => ({ label: statisticsSpans[value].label, value }))
</script>

<!-- Every statistic on a page follows this one choice, which the console remembers across pages. -->
<template>
  <c-select-menu
    v-model="preferences.statisticsSpan"
    aria-label="Statistics Span"
    :items
    :search-input="false"
    size="xs"
    value-key="value"
    variant="ghost"
  />
</template>

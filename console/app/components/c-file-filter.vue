<script lang="ts" setup>
import icons from '@/icons'

const { count, loading = false } = defineProps<{
  /** How many entries the filter leaves showing. */
  count: number
  loading?: boolean
}>()

const filter = defineModel<string>({ required: true })
</script>

<template>
  <c-input
    v-model="filter"
    aria-label="Filter"
    class="min-w-32 flex-1"
    :icon="icons.search"
    :loading
    size="sm"
    :spellcheck="false"
  >
    <template #trailing>
      <c-badge color="neutral" size="sm" variant="outline">{{ count }}</c-badge>
    </template>
  </c-input>
</template>

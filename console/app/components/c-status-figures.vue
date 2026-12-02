<script lang="ts">
/** One figure of a status card: a short label, its value and an optional line under it. */
export type StatusFigure = {
  label: string
  value: string
  detail?: string
  color?: 'neutral' | 'success' | 'warning' | 'error'
  to?: string
}
</script>

<script lang="ts" setup>
const { figures } = defineProps<{ figures: StatusFigure[] }>()

const valueClass = {
  neutral: 'text-highlighted',
  success: 'text-success',
  warning: 'text-warning',
  error: 'text-error',
}
</script>

<!-- A row of headline figures in one card, each cell a link where it has somewhere to go. -->
<template>
  <section
    class="border-default bg-card divide-default grid divide-x overflow-hidden rounded-md border"
    :style="{ gridTemplateColumns: `repeat(${figures.length}, minmax(0, 1fr))` }"
  >
    <component
      :is="figure.to != null ? 'nuxt-link' : 'div'"
      v-for="figure in figures"
      :key="figure.label"
      class="flex flex-col gap-0.5 px-3 py-2.5"
      :class="figure.to != null && 'hover:bg-hover'"
      :to="figure.to"
    >
      <c-text class="text-muted" variant="th">{{ figure.label }}</c-text>
      <c-text :class="valueClass[figure.color ?? 'neutral']" variant="value">
        {{ figure.value }}
      </c-text>
      <c-text v-if="figure.detail != null" variant="description">{{ figure.detail }}</c-text>
    </component>
  </section>
</template>

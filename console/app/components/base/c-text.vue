<script lang="ts">
export type TextVariant =
  | 'title1'
  | 'title2'
  | 'title3'
  | 'body1'
  | 'body2'
  | 'body3'
  | 'th'
  | 'label'
  | 'description'
  | 'value'
  | 'mono-lg'
  | 'mono-md'
  | 'mono-sm'
  | 'mono-xs'

export const variantClasses: Record<TextVariant, string> = {
  // Sizes come from the theme's scale. Headings sit one step above the text under them and take
  // a medium weight, which carries their rank where a size step alone would be too slight.
  title1: 'text-lg font-medium',
  title2: 'text-base font-medium',
  title3: 'text-sm font-medium',
  body1: 'text-base font-normal',
  body2: 'text-sm font-normal',
  body3: 'text-xs font-normal',
  th: 'text-xs font-medium',
  // A form field's or a preference's name, read as the question its control answers.
  label: 'text-sm font-medium',
  description: 'text-2xs text-muted',
  value: 'text-xl font-light',
  'mono-lg': 'font-mono text-sm font-normal whitespace-pre',
  'mono-md': 'font-mono text-xs font-normal whitespace-pre',
  'mono-sm': 'font-mono text-2xs font-normal whitespace-pre',
  'mono-xs': 'font-mono text-3xs font-normal whitespace-pre',
}
</script>

<script lang="ts" setup>
const { element, inline = false } = defineProps<{
  variant: TextVariant
  /** Flows with the text around it, for a phrase set inside a sentence. Applies to a named
  `element` as well, so a heading can be laid out beside other text. */
  inline?: boolean
  /** The tag to render, for a heading or preformatted text. */
  element?: string
}>()

// Block otherwise, because the vertical spacing utilities and `truncate` that most call sites
// carry have no effect on an inline box.
const tag = $computed(() => element ?? (inline ? 'span' : 'div'))
</script>

<template>
  <component :is="tag" :class="[variantClasses[variant], inline && 'inline']">
    <slot />
  </component>
</template>

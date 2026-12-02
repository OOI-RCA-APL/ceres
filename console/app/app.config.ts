// Nuxt UI gives every solid variant one shared foreground that flips with the color mode, which
// leaves a filled button reading white in one mode and near-black in the other. These colors are
// fixed rather than mode-dependent, so their text is too. Neutral is left alone, being the one
// color that does track the mode.
const solidColors = ['primary', 'success', 'warning', 'error', 'info'] as const

const solidOnWhiteText = solidColors.map((color) => ({
  color,
  variant: 'solid' as const,
  class: 'text-white',
}))

// Filled primary takes the deep brand blue in both modes, since dark mode's lighter primary under
// white text washes out.
const solidPrimaryFill = {
  color: 'primary' as const,
  variant: 'solid' as const,
  class:
    'bg-primary-fill hover:bg-primary-fill/85 active:bg-primary-fill/85 disabled:bg-primary-fill aria-disabled:bg-primary-fill',
}

export default defineAppConfig({
  ui: {
    colors: {
      primary: 'brand',
      success: 'green',
      warning: 'amber',
      error: 'red',
      info: 'cyan',
      neutral: 'neutral',
    },
    button: { compoundVariants: [...solidOnWhiteText, solidPrimaryFill] },
    badge: { compoundVariants: [...solidOnWhiteText, solidPrimaryFill] },
    // Dense, like the console's menus and selects, since tables here summarize rather than browse.
    table: {
      slots: {
        thead: 'bg-muted',
        th: 'px-3 py-1.5 text-xs font-medium text-muted',
        td: 'px-3 py-1.5 text-sm text-default',
      },
    },
    // A pill tab strip here picks a view rather than a destination. Its active segment lifts one
    // surface step instead of filling with a bright color.
    tabs: {
      slots: { list: 'p-0.5' },
      variants: { size: { xs: { trigger: 'px-2 py-0.5 text-xs gap-1' } } },
      compoundVariants: [
        {
          variant: 'pill',
          orientation: 'horizontal',
          class: { indicator: 'inset-y-0.5' },
        },
        {
          color: 'neutral',
          variant: 'pill',
          class: {
            indicator: 'bg-accented shadow-none',
            trigger: 'text-muted data-[state=active]:text-highlighted outline-accented',
          },
        },
      ],
    },
  },
})

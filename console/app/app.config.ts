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

// Every filled color takes its deep 600 step in both modes, since dark mode's lighter seeds under
// white text wash out. Written out per color so the Tailwind scanner sees each class.
const solidFills = [
  {
    color: 'primary' as const,
    class:
      'bg-primary-fill hover:bg-primary-fill/85 active:bg-primary-fill/85 disabled:bg-primary-fill aria-disabled:bg-primary-fill',
  },
  {
    color: 'success' as const,
    class:
      'bg-success-fill hover:bg-success-fill/85 active:bg-success-fill/85 disabled:bg-success-fill aria-disabled:bg-success-fill',
  },
  {
    color: 'warning' as const,
    class:
      'bg-warning-fill hover:bg-warning-fill/85 active:bg-warning-fill/85 disabled:bg-warning-fill aria-disabled:bg-warning-fill',
  },
  {
    color: 'error' as const,
    class:
      'bg-error-fill hover:bg-error-fill/85 active:bg-error-fill/85 disabled:bg-error-fill aria-disabled:bg-error-fill',
  },
  {
    color: 'info' as const,
    class:
      'bg-info-fill hover:bg-info-fill/85 active:bg-info-fill/85 disabled:bg-info-fill aria-disabled:bg-info-fill',
  },
].map((fill) => ({ ...fill, variant: 'solid' as const }))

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
    button: { compoundVariants: [...solidOnWhiteText, ...solidFills] },
    badge: { compoundVariants: [...solidOnWhiteText, ...solidFills] },
    // Dense, like the console's menus and selects, since tables here summarize rather than browse.
    // The header row carries no fill, its rule alone setting it off from the rows.
    table: {
      slots: {
        th: 'h-table-header px-3 py-0 text-xs font-medium text-muted',
        td: 'h-item px-3 py-0 text-sm text-default',
      },
    },
    // A field's label and description match a preference row's, the same question either way.
    formField: {
      slots: {
        label: 'text-sm font-medium',
        description: 'text-2xs text-muted',
      },
    },
    // A switch's description matches a field's, and the switch stays as compact as its rows.
    switch: {
      slots: { description: 'text-2xs text-muted' },
      defaultVariants: { size: 'xs' },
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
    // Toasts sit compact at the bottom, centered on the page beside the drawer and clear of the
    // footer, rather than on the whole window. They wear a card's surface and border, the color
    // carried by the icon and a thin countdown along the bottom edge.
    toast: {
      slots: {
        root: 'gap-2 rounded-md border border-default bg-card px-3 py-2 shadow-[0_2px_10px] shadow-shadow ring-0',
        title: 'text-xs font-medium',
        description: 'text-xs',
        icon: 'size-4',
        progress: 'h-0.5',
      },
      variants: { title: { true: { description: 'mt-0.5' } } },
    },
    toaster: {
      slots: { viewport: 'sm:w-80' },
      variants: {
        position: {
          'bottom-center': {
            viewport: [
              'left-[calc(50%+var(--console-drawer-inset,0px)/2)]',
              'bottom-[calc(var(--console-footer-height)+0.75rem)]!',
            ].join(' '),
          },
        },
      },
    },
  },
})

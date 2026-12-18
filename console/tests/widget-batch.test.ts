import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, reactive } from 'vue'

import type { WidgetBatch } from '@/workspace/widget-batch'
import { provideWidgetBatch } from '@/workspace/widget-batch'

type Fake = { id: string; type: 'button'; name: string; color: string; tooltip: string }

/** Edits `widgets` through a batch, handing it back for the test to drive. */
function batchOf(widgets: Fake[]): WidgetBatch {
  let batch: WidgetBatch | null = null
  mount(
    defineComponent({
      setup() {
        batch = provideWidgetBatch(widgets as never)
        return () => h('div')
      },
    }),
  )

  return batch as unknown as WidgetBatch
}

const fakes = () =>
  reactive<Fake[]>([
    { id: 'a', type: 'button', name: 'one', color: 'primary', tooltip: 'same' },
    { id: 'b', type: 'button', name: 'two', color: 'error', tooltip: 'same' },
  ])

describe('a widget batch', () => {
  it('marks the fields the widgets disagree on', () => {
    const batch = batchOf(fakes())

    expect(['name', 'color', 'tooltip'].map(batch.isMixed)).toEqual([true, true, false])
  })

  it('sets a chosen value on every widget and stops calling it mixed', async () => {
    const widgets = fakes()
    const batch = batchOf(widgets)

    ;(batch.draft as unknown as Fake).color = 'success'
    await nextTick()

    expect(widgets.map((widget) => widget.color)).toEqual(['success', 'success'])
    expect(batch.isMixed('color')).toBe(false)
  })

  it('leaves the fields it was not given alone', async () => {
    const widgets = fakes()
    const batch = batchOf(widgets)

    ;(batch.draft as unknown as Fake).tooltip = 'new'
    await nextTick()

    expect(widgets.map((widget) => [widget.name, widget.color])).toEqual([
      ['one', 'primary'],
      ['two', 'error'],
    ])
  })

  it('keeps setting a field once chosen, back to the first value included', async () => {
    const widgets = fakes()
    const batch = batchOf(widgets)
    const draft = batch.draft as unknown as Fake

    draft.color = 'success'
    await nextTick()
    draft.color = 'primary'
    await nextTick()

    expect(widgets.map((widget) => widget.color)).toEqual(['primary', 'primary'])
  })
})

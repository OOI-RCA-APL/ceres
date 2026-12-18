import { cloneDeep, isEqual } from 'lodash-es'
import type { InjectionKey } from 'vue'
import { inject, provide, reactive, toRaw, watch } from 'vue'

import type { Widget } from '@/workspace/models'

/** Several widgets of one kind edited through one settings dialog. */
export type WidgetBatch = {
  /** The widget the dialog edits: a copy of the first one, whose values the dialog shows and
  reasons from where the widgets disagree. */
  draft: Widget

  /** How many widgets the dialog edits. */
  count: number

  /** Whether the widgets disagree on the top-level field `key` and no value has been chosen. */
  isMixed: (key: string) => boolean
}

const widgetBatchKey: InjectionKey<WidgetBatch> = Symbol('widget-batch')

/** Edit `widgets` through one draft. A field the dialog changes is copied onto every widget from
then on, so choosing a value for a mixed field sets it on all of them and nothing else changes.

The draft starts as the first widget rather than with mixed fields emptied, since settings
components reason from their fields, such as clearing a procedure the chosen address lacks, and
would otherwise write those conclusions onto every widget. */
export function provideWidgetBatch(widgets: Widget[]): WidgetBatch {
  const first = widgets[0]
  if (first == null) {
    throw new Error('A widget batch needs at least one widget.')
  }

  const initial = cloneDeep(toRaw(first)) as Record<string, unknown>
  const draft = reactive(cloneDeep(toRaw(first))) as Widget
  const mixed = reactive(
    new Set(
      Object.keys(initial).filter((key) =>
        widgets.some((widget) => !isEqual((widget as Record<string, unknown>)[key], initial[key])),
      ),
    ),
  )
  const touched = new Set<string>()

  watch(
    () => draft,
    () => {
      const current = draft as Record<string, unknown>
      for (const key of Object.keys(current)) {
        if (key === 'id') {
          continue
        }

        if (!touched.has(key) && !isEqual(current[key], initial[key])) {
          touched.add(key)
          mixed.delete(key)
        }

        if (touched.has(key)) {
          for (const widget of widgets) {
            const target = widget as Record<string, unknown>
            if (!isEqual(target[key], current[key])) {
              target[key] = cloneDeep(toRaw(current[key]))
            }
          }
        }
      }
    },
    { deep: true },
  )

  const batch: WidgetBatch = {
    draft,
    count: widgets.length,
    isMixed: (key) => mixed.has(key),
  }
  provide(widgetBatchKey, batch)

  return batch
}

/** The batch a settings dialog edits, or null when it edits one widget. */
export function useWidgetBatch(): WidgetBatch | null {
  return inject(widgetBatchKey, null)
}

/** Whether the field `key` is mixed in the dialog's batch, false outside one. */
export function useMixedFields(): (key: string) => boolean {
  const batch = useWidgetBatch()
  return (key) => batch?.isMixed(key) ?? false
}

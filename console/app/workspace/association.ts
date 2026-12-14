import type { WorkspaceData } from './models'

import { type Address, AddressSelector, engineRoot } from '@/api/address'

// Raw JSON rather than parsed widgets, so this walk reads the same fields the server's own
// `pin_widget_addresses` does and leaves everything else exactly as stored.
type Raw = Record<string, unknown>

const addressKeys = ['address', 'commandAddress', 'particleAddress', 'procedureAddress']
const pageKeys = ['pages', 'slides', 'tabs']
const listKeys = ['buttons', 'particles']

function isRaw(value: unknown): value is Raw {
  return value != null && typeof value === 'object' && !Array.isArray(value)
}

/** One field holding an address, as the holder and the key it sits under. */
type AddressSlot = [holder: Raw, key: string]

/** The `value` slot of every address condition in a filter query, at any depth. */
function* querySlots(query: unknown): Generator<AddressSlot> {
  if (!Array.isArray(query)) {
    return
  }

  for (const item of query.filter(isRaw)) {
    if (item.kind === 'address') {
      yield [item, 'value']
    }

    yield* querySlots(item.children)
  }
}

/** The address slots of the standard filter and query `holder` keeps. */
function* filteredSlots(holder: Raw): Generator<AddressSlot> {
  if (isRaw(holder.filter)) {
    yield [holder.filter, 'address']
  }

  yield* querySlots(holder.query)
}

/** The address slots of one data source: its own, and a records source's filter and query. */
function* sourceSlots(source: unknown): Generator<AddressSlot> {
  if (!isRaw(source)) {
    return
  }

  yield [source, 'address']
  yield* filteredSlots(source)
}

/** Every field of `widget` holding a component address or selector, the same fields the server's
`_address_slots` reads and rewrites. A slot whose key is missing reads as unset. */
function* addressSlots(widget: Raw): Generator<AddressSlot> {
  for (const key of addressKeys) {
    yield [widget, key]
  }

  for (const key of listKeys) {
    const entries = widget[key]
    if (Array.isArray(entries)) {
      for (const entry of entries.filter(isRaw)) {
        yield [entry, 'address']
      }
    }
  }

  yield* filteredSlots(widget)
  yield* sourceSlots(widget.source)
  if (Array.isArray(widget.entries)) {
    for (const entry of widget.entries.filter(isRaw)) {
      yield* sourceSlots(entry.source)
    }
  }
}

/** Every widget in a raw layout, including those on carousel slides and tab pages. */
function* widgetsIn(layout: unknown): Generator<Raw> {
  if (!Array.isArray(layout)) {
    return
  }

  for (const row of layout) {
    const widgets = isRaw(row) ? row.widgets : null
    if (!Array.isArray(widgets)) {
      continue
    }

    for (const widget of widgets) {
      if (!isRaw(widget)) {
        continue
      }

      yield widget
      for (const key of pageKeys) {
        const pages = widget[key]
        if (Array.isArray(pages)) {
          for (const page of pages) {
            if (isRaw(page)) {
              yield* widgetsIn(page.layout)
            }
          }
        }
      }
    }
  }
}

function pin(value: unknown, scope: Address): unknown {
  if (typeof value !== 'string' || value === '') {
    return value
  }

  // The server reads a bare `all` as `:all` before resolving it, which `asAbsolute` does not.
  const normalized = value
    .split('|')
    .map((segment) => (segment === 'all' ? ':all' : segment))
    .join('|')
  try {
    return AddressSelector.parse(normalized).asAbsolute(scope).toString()
  } catch {
    return value
  }
}

/** The query string a video widget reads, `@component::queries::name`, whose leading address
names its component. */
function videoQueryAddress(widget: Raw): string | null {
  return typeof widget.query === 'string' && widget.query.includes('::')
    ? (widget.query.split('::', 1)[0] ?? null)
    : null
}

/** Every address value a raw widget holds. */
function addressValues(widget: Raw): unknown[] {
  return [...addressSlots(widget)]
    .map(([holder, key]) => holder[key])
    .concat(videoQueryAddress(widget))
}

function pinWidget(widget: Raw, scope: Address) {
  for (const [holder, key] of addressSlots(widget)) {
    if (key in holder) {
      holder[key] = pin(holder[key], scope)
    }
  }

  if (typeof widget.query === 'string' && widget.query.includes('::')) {
    const at = widget.query.indexOf('::')
    widget.query = `${pin(widget.query.slice(0, at), scope) as string}${widget.query.slice(at)}`
  }
}

/** A copy of `data` as raw JSON, with every relative widget address resolved against `scope`.

Mirrors the server's `pin_widget_addresses`, which a change of placement runs on its own. A copy
made elsewhere is a new workspace, so it is pinned here before it is created. An unset or empty
address is left as it is, since it stands for whatever placement the workspace has.
*/
export function pinWidgetAddresses(data: WorkspaceData, scope: Address): Raw {
  const raw = JSON.parse(JSON.stringify(data)) as Raw
  for (const widget of widgetsIn(raw.layout)) {
    pinWidget(widget, scope)
  }

  return raw
}

/** How many widgets of pinned `data` name a component outside `placement`.

A workspace on a component reaches only that component and those beneath it, so these widgets would
show nothing there. The engine root reaches everything.
*/
export function widgetsOutside(data: Raw, placement: string): number {
  if (placement === engineRoot) {
    return 0
  }

  let count = 0
  for (const widget of widgetsIn(data.layout)) {
    const outside = addressValues(widget).some(
      (value) =>
        typeof value === 'string' &&
        value.split('|').some((segment) => {
          const base = segment.split(':', 1)[0] ?? ''
          return (
            base.startsWith('@') &&
            base !== '@' &&
            base !== placement &&
            !base.startsWith(`${placement}.`)
          )
        }),
    )
    if (outside) {
      count++
    }
  }

  return count
}

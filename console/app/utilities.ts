import { debounce, isEqual } from 'lodash-es'
import Prism from 'prismjs'
import { titleCase } from 'title-case'
import { type ComputedRef, type Ref, computed, shallowRef, watch } from 'vue'
import type * as z from 'zod'

import 'prismjs/components/prism-json'
import 'prismjs/components/prism-log'
import 'prismjs/components/prism-yaml'

import { type Datetime, utc } from '@/time'

export type Plain =
  string | number | boolean | null | undefined | { [property: string]: Plain } | Plain[]
export type MaybeRef<T> = Ref<T> | T
export type MaybePromise<T> = Promise<T> | T

/**
 * Return `true` if the plain object representations of the two values are deeply equal, while
 * ignoring order of object properties.
 */
export function isStructurallyEqual(left: unknown, right: unknown) {
  return isEqual(deepClone(left), deepClone(right))
}

/**
 * Deep clone a value using JSON serialization.
 */
export function deepClone<T>(value: T) {
  return JSON.parse(JSON.stringify(value))
}

/** Run `action` once the menu that asked for it has finished closing.

A menu hands focus back to its own trigger as it goes, and anything reaching for focus sooner
loses it again: a popup reads the hand-back as a click away, and a fresh field loses its caret.
*/
export function afterMenuCloses(action: () => void) {
  setTimeout(action, 150)
}

/** Open the context menu around the element handling `event`, below its corner, as a right click
there would. A row's button calls it so that every row shares the list's one menu. */
export function openContextMenu(event: MouseEvent) {
  const element = event.currentTarget
  if (element instanceof Element) {
    const { left, bottom } = element.getBoundingClientRect()
    const press = { bubbles: true, cancelable: true, clientX: left, clientY: bottom }
    element.dispatchEvent(new MouseEvent('contextmenu', press))
  }
}

export function debouncedComputed<T>(factory: () => T, delay: number): ComputedRef<T> {
  const result: Ref<T> = shallowRef(factory())
  watch(
    () => factory(),
    debounce((update) => {
      result.value = update
    }, delay),
  )

  return computed(() => result.value)
}

export function selectFile(options?: { accept?: string; multiple: false }): Promise<File | null>
export function selectFile(options?: { accept?: string; multiple: true }): Promise<File[] | null>
export function selectFile({
  accept: contentType,
  multiple,
}: Partial<{
  accept: string
  multiple: boolean
}> = {}) {
  return new Promise<File | File[] | null>((resolve) => {
    const input: HTMLInputElement = document.createElement('input')
    input.type = 'file'
    input.multiple = multiple ?? false
    input.accept = contentType ?? '*/*'
    input.addEventListener('change', async () => {
      if (input.files == null || input.files.length === 0) {
        return null
      }

      resolve(Array.from(input.files))
    })

    input.click()
  })
}

export type HighlightLanguage =
  | 'bash'
  | 'css'
  | 'ini'
  | 'javascript'
  | 'json'
  | 'log'
  | 'markdown'
  | 'markup'
  | 'python'
  | 'rust'
  | 'sql'
  | 'toml'
  | 'typescript'
  | 'yaml'

// Prism's core holds markup, css and javascript, and the console's own views load json, log and
// yaml up front, so only a file preview waits on the rest.
const highlightLoaders: Partial<Record<HighlightLanguage, () => Promise<unknown>>> = {
  bash: () => import('prismjs/components/prism-bash'),
  ini: () => import('prismjs/components/prism-ini'),
  markdown: () => import('prismjs/components/prism-markdown'),
  python: () => import('prismjs/components/prism-python'),
  rust: () => import('prismjs/components/prism-rust'),
  sql: () => import('prismjs/components/prism-sql'),
  toml: () => import('prismjs/components/prism-toml'),
  typescript: () => import('prismjs/components/prism-typescript'),
}

/** Load the grammar `highlight` needs for `language`, at once for one already loaded. */
export async function loadHighlightLanguage(language: HighlightLanguage): Promise<void> {
  await highlightLoaders[language]?.()
}

/** `text` as highlighted HTML, which Prism escapes. Throws for a grammar not yet loaded, so a
caller with a language outside the eager set awaits `loadHighlightLanguage` first. */
export function highlight(text: string, language: HighlightLanguage): string {
  const grammar = Prism.languages[language]
  if (grammar == null) {
    throw new Error(`The ${language} grammar is not loaded.`)
  }

  return Prism.highlight(text, grammar, language)
}

/** An array schema that drops unparsable elements with an error log instead of failing whole. */
export function safeArrayOf<T>(type: z.ZodType<T>, typeName?: string) {
  return type.array().catch(({ input }) => {
    const results = [] as T[]
    if (Array.isArray(input)) {
      for (const current of input) {
        const { data: parsed, error } = type.safeParse(current)
        if (error != null) {
          console.error(`Failed to parse ${typeName ?? 'object'}`, error)
        } else {
          results.push(parsed as T)
        }
      }
    }

    return results
  })
}

type PendingEntry<T> = {
  timestamp: Datetime
  promise: Promise<T>
  waiters: number
}

export type DataloaderFunction<T> = (filter: any, options?: DataloaderOptions) => Promise<T>

export type DataloaderOptions = Partial<{
  cache: number | false // Milliseconds before pending promises are considered stale.
  key: (filter: any) => string
}>

/** Wrap a fetch so concurrent calls with the same filter share one in-flight promise. */
export function dataloader<F extends DataloaderFunction<T>, T>(
  factory: F,
  { cache: defaultCache = 50, key: defaultKeyFactory = JSON.stringify }: DataloaderOptions = {},
) {
  const pending = new Map<string, PendingEntry<T>>()
  async function wrapper(filter: Parameters<F>[0], dataloaderOptions: DataloaderOptions = {}) {
    const cache = dataloaderOptions.cache ?? defaultCache
    if (!cache || cache <= 0) {
      return await factory(filter)
    }

    const keyFactory = dataloaderOptions.key ?? defaultKeyFactory
    const key = keyFactory(filter)
    let entry = pending.get(key)

    if (entry && entry.timestamp.isAfter(utc().subtract(cache, 'ms'))) {
      entry.waiters++
      try {
        return await entry.promise
      } finally {
        if (--entry.waiters === 0) {
          pending.delete(key)
        }
      }
    }

    const promise = factory(filter)
    entry = { timestamp: utc(), promise, waiters: 1 }
    pending.set(key, entry)
    try {
      return await promise
    } finally {
      if (--entry.waiters === 0) {
        pending.delete(key)
      }
    }
  }

  Object.defineProperty(wrapper, 'name', { value: factory.name })
  return wrapper as (
    filter: Parameters<typeof factory>[0],
    dataloaderOptions?: DataloaderOptions,
  ) => Promise<T>
}

export function roundTo(number: number, increment: number, offset: number = 0) {
  return Math.round((number - offset) / increment) * increment + offset
}

/** `size` bytes in the largest binary unit that keeps the number at one or more, or blank. */
export function formatByteSize(size: number | null): string {
  if (size == null) {
    return ''
  }

  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const power = size < 1 ? 0 : Math.min(Math.floor(Math.log2(size) / 10), units.length - 1)
  return `${(size / 1024 ** power).toFixed(power === 0 ? 0 : 1)} ${units[power]}`
}

/** A duration of `seconds`, in whole milliseconds under a second and in seconds above it. */
export function formatSeconds(seconds: number): string {
  return seconds < 1 ? `${formatNumber(seconds * 1000, 0)} ms` : `${formatNumber(seconds, 2)} s`
}

/** Render `value` to at most `decimals` places, grouped, and without trailing zeros.

A reading that lands on a whole number reads as one, so a gauge sitting at 15568 does not pad
itself out to two places nobody asked for.
*/
export function formatNumber(value: number, decimals: number): string {
  if (!Number.isFinite(value)) {
    return String(value)
  }

  return new Intl.NumberFormat(undefined, { maximumFractionDigits: decimals }).format(value)
}

// In development the engine is reached on its own port, because the dev proxy covers
// plain HTTP but cannot upgrade websockets. Production serves same-origin.
function originUrl(protocol: string, relative: string) {
  const port = import.meta.dev
    ? `:${import.meta.env.VITE_CERES_API_PORT ?? '8080'}`
    : window.location.port !== ''
      ? ':' + window.location.port
      : ''
  return `${protocol}://${window.location.hostname}${port}${relative}`
}

export function getWebSocketUrl(relative: string) {
  return originUrl(window.location.protocol.startsWith('https') ? 'wss' : 'ws', relative)
}

/**
 * The engine's own address for `relative`, which in development is a port other than the page's.
 *
 * For an element's `src` only. The engine answers no CORS, so a `fetch` of this address fails in
 * development. A `fetch` takes `new URL(relative, window.location.href)`, through the dev proxy.
 */
export function getHttpUrl(relative: string) {
  return originUrl(window.location.protocol.startsWith('https') ? 'https' : 'http', relative)
}

/** `text` as title-cased words, split at `-`, `_`, whitespace and a camelCase hump. */
export function toTitle(text: string): string {
  return titleCase(text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_ \t\n\r]+/g, ' '))
}

/** Put `text` on the clipboard. Call it inside the click that asked, before any `await`, since a
page served over plain HTTP has no clipboard API and the fallback copies only within that click. */
export async function copyText(text: string) {
  const clipboard: Clipboard | undefined = navigator.clipboard
  if (clipboard == null) {
    copyTextBySelection(text)
    return
  }

  await clipboard.writeText(text)
}

/** Copy `text` through a hidden field's selection, the one copy a page outside a secure context
may make. */
function copyTextBySelection(text: string) {
  const focused = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.readOnly = true
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.append(field)
  field.select()
  try {
    if (!document.execCommand('copy')) {
      throw new Error('The browser refused to copy.')
    }
  } finally {
    field.remove()
    if (focused instanceof HTMLElement) {
      focused.focus()
    }
  }
}

/** Menu `content` props that keep a closing menu's focus restore from interrupting an edit.

A closing menu moves focus back to what held it before opening, which would take it from an
inline edit the menu itself just opened and leave the field with nothing to blur.
*/
export function keepFocusWhile(editing: () => boolean) {
  return {
    onCloseAutoFocus: (event: Event) => {
      if (editing()) {
        event.preventDefault()
      }
    },
  }
}

/** Save what the same-origin `url` answers as a download named `name`, or by the name the
response gives when `name` is empty. */
export function downloadFrom(url: string, name = '') {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
}

/** Save `content` as a file download named `name`. */
export function downloadFile(name: string, content: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([content], { type }))
  downloadFrom(url, name)
  URL.revokeObjectURL(url)
}

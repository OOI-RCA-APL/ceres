import {
  type QueryClient,
  type QueryKey,
  type Register,
  type UseQueryDefinedReturnType,
  type UseQueryOptions,
  type UseQueryReturnType,
  useQuery as useQueryBase,
} from '@tanstack/vue-query'
import { useMounted } from '@vueuse/core'
import { isEqual } from 'lodash-es'
import { defineStore } from 'pinia'
import { v7 } from 'uuid'
import { watchEffect, onUnmounted, type MaybeRef, type MaybeRefOrGetter, toValue } from 'vue'
import * as z from 'zod'

import { useConsoleVersion } from '@/console-version'
import { type ErrorInfo, Failure } from '@/errors'
import { getWebSocketUrl } from '@/utilities'

export type RequestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type RequestOptions<TParseModel extends z.ZodType = z.ZodAny> = {
  query?: Record<string, unknown> | null
  data?: Record<string, unknown> | unknown[] | null
  init?: RequestInit
  parse?: TParseModel
  /** Milliseconds before the request fails with `request-timeout-error`. A request the browser
  holds in its connection queue otherwise waits forever, with nothing reaching the server. */
  timeout?: number
}

/** The signal that aborts a request after `timeout`, combined with the caller's own signal. */
export function timeoutSignal(timeout: number | undefined, signal: AbortSignal | null | undefined) {
  if (timeout == null) {
    return signal ?? undefined
  }

  const timer = AbortSignal.timeout(timeout)
  return signal == null ? timer : AbortSignal.any([signal, timer])
}

/** Whether `error` is the `fetch` rejection that `AbortSignal.timeout` produces. */
export function isTimeoutError(error: unknown) {
  return error instanceof DOMException && error.name === 'TimeoutError'
}

const defaultRequestInit: RequestInit = {
  credentials: 'include',
  redirect: 'follow',
  headers: {
    'Content-Type': 'application/json',
  },
}

export async function request<TParseModel extends z.ZodType = z.ZodAny>(
  method: RequestMethod,
  path: string,
  { query, data, parse, init, timeout }: RequestOptions<TParseModel> = {},
): Promise<z.infer<TParseModel>> {
  let response: Response
  try {
    response = await fetch(query != null ? path + createQueryParameters(query) : path, {
      ...defaultRequestInit,
      ...init,
      signal: timeoutSignal(timeout, init?.signal),
      method,
      body: data != null ? JSON.stringify(data) : undefined,
    })
  } catch (error) {
    if (timeout != null && isTimeoutError(error)) {
      console.error(`${method} ${path}: no response within ${timeout} ms (request-timeout-error)`)
      throw new Failure({ __error__: true, type: 'request-timeout-error', timeout })
    }

    throw error
  }

  // A 202 or 204 carries no body, which is an answer rather than a malformed one.
  if (response.status === 202 || response.status === 204) {
    return undefined as z.infer<TParseModel>
  }

  let result: unknown
  try {
    result = await response.json()
  } catch (error) {
    console.error(`${method} ${path}: ${response.status} (non-json-response-error)`)
    throw new Failure({
      __error__: true,
      type: 'non-json-response-error',
      message: String(error),
    })
  }

  if (response.status >= 400) {
    console.error(`${method} ${path}: ${response.status}`)
    throw new Failure(result as ErrorInfo)
  }

  if (parse == null) {
    return result as z.infer<TParseModel>
  }

  try {
    return await parse.parseAsync(result)
  } catch (error) {
    if (error instanceof z.ZodError) {
      console.error(
        `${method} ${path}: ${response.status} (response-parse-error) ${JSON.stringify(
          error.issues,
        )}`,
      )
      throw new Failure({
        __error__: true,
        type: 'response-parse-error',
        issues: error.issues,
      })
    } else {
      throw error
    }
  }
}

async function get<TParseModel extends z.ZodType = z.ZodAny>(
  path: string,
  options?: Omit<RequestOptions<TParseModel>, 'data'>,
) {
  return request('GET', path, options)
}

async function post<TParseModel extends z.ZodType = z.ZodAny>(
  path: string,
  options?: RequestOptions<TParseModel>,
) {
  return request('POST', path, options)
}

async function put<TParseModel extends z.ZodType = z.ZodAny>(
  path: string,
  options?: RequestOptions<TParseModel>,
) {
  return request('PUT', path, options)
}

async function patch<TParseModel extends z.ZodType = z.ZodAny>(
  path: string,
  options?: RequestOptions<TParseModel>,
) {
  return request('PATCH', path, options)
}

async function del<TParseModel extends z.ZodType = z.ZodAny>(
  path: string,
  options?: RequestOptions<TParseModel>,
) {
  return request('DELETE', path, options)
}

export type StreamInput = {
  id?: string
  path: string
  // Loosely typed so callers can pass refs of their own filter shapes.
  query?: MaybeRef<any> | null
}

export type Stream = {
  id: string
  path: string
  query?: Record<string, unknown> | null
}

export type StreamOptions = Readonly<{
  disable?: MaybeRefOrGetter<boolean>
}>

export type UseStreamOptions<TParseModel extends z.ZodType> = {
  stream: MaybeRefOrGetter<StreamInput | StreamInput[]>
  disable?: MaybeRefOrGetter<boolean>
  parse: TParseModel
  onReceive?: (message: z.infer<TParseModel>, stream: Stream) => unknown
}

type StreamEntry = {
  stream: Stream
  socket: WebSocket | null
}

function useStream<TParseModel extends z.ZodType>(options: UseStreamOptions<TParseModel>) {
  const consoleVersion = useConsoleVersion()
  const ids = [] as string[]
  function getId(index: number) {
    while (ids.length <= index) {
      ids.push(v7())
    }
    return ids[index]!
  }

  const mounted = $(useMounted())
  const disabled = $computed(() => toValue(options.disable) ?? false)

  const streams = $computed<Stream[]>(() => {
    const input = toValue(options.stream)
    return (Array.isArray(input) ? input : [input]).map((current, index) => ({
      id: current.id ?? getId(index),
      path: current.path,
      query: toValue(current.query),
    }))
  })

  /** Open sockets, held outside the reactive graph and keyed by stream.

  A plain map rather than a ref, because the effect below both reads and writes it. A reactive
  record would have the write retrigger the effect that made it, and each pass opened another
  socket while orphaning the one before it, so a long session accumulated hundreds of live streams
  all pushing the same data. Stale snapshots from the slower ones then landed after fresh ones and
  the interface flickered between them.
  */
  const entries = new Map<string, StreamEntry>()

  function closeEntry(id: string) {
    entries.get(id)?.socket?.close()
    entries.delete(id)
  }

  function open(stream: Stream) {
    const entry: StreamEntry = { stream, socket: null }
    // A replaced socket can still deliver queued messages and its close, which belong to the stream
    // it was opened for and must neither reach the caller nor close the socket replacing it.
    const isCurrent = () => entries.get(stream.id) === entry
    entry.socket = createSocket(stream, options, isCurrent, () => onClose(stream, entry))
    entries.set(stream.id, entry)
  }

  function onClose(stream: Stream, closed: StreamEntry) {
    const entry = entries.get(stream.id)
    if (entry !== closed) {
      return
    }

    entry.socket?.close()
    entry.socket = null
    if (!mounted || disabled) {
      return
    }

    setTimeout(() => {
      const current = entries.get(stream.id)
      if (
        !disabled &&
        mounted &&
        current != null &&
        current.socket == null &&
        isEqual(current.stream, stream)
      ) {
        void consoleVersion.check()
        open(stream)
      }
    }, 1000)
  }

  function clear() {
    for (const id of [...entries.keys()]) {
      closeEntry(id)
    }
  }

  window.addEventListener('unload', clear)

  onUnmounted(() => {
    window.removeEventListener('unload', clear)
    clear()
  })

  watchEffect(() => {
    const wanted = streams
    const wantedIds = new Set(wanted.map((stream) => stream.id))

    // Streams no longer asked for, including every one of them while disabled.
    for (const id of [...entries.keys()]) {
      if (disabled || !wantedIds.has(id)) {
        closeEntry(id)
      }
    }

    if (disabled) {
      return
    }

    for (const stream of wanted) {
      const entry = entries.get(stream.id)

      // Already connected to exactly this, so it is left alone. Reopening an unchanged stream is
      // what leaked, since the socket being replaced was never closed.
      if (entry != null && entry.socket != null && isEqual(entry.stream, stream)) {
        continue
      }

      closeEntry(stream.id)
      open(stream)
    }
  })
}

function createSocket<TParseModel extends z.ZodType>(
  stream: Stream,
  options: UseStreamOptions<TParseModel>,
  isCurrent: () => boolean,
  onClose: () => unknown,
) {
  const url = getWebSocketUrl(stream.path) + createQueryParameters(stream.query ?? {})
  const socket = new WebSocket(url)
  socket.addEventListener('open', () => {
    console.log(`Connected to '${url}'.`)
  })

  socket.addEventListener('message', (event) => {
    if (!isCurrent()) {
      return
    }

    let data: any
    try {
      data = JSON.parse(event.data)
    } catch {
      console.log(`Invalid JSON message from '${url}': '${event.data}'`)
      return
    }

    const result = options.parse.safeParse(data)
    if (result.success) {
      if (options.onReceive != null) {
        options.onReceive(result.data as z.infer<TParseModel>, stream)
      }
    } else {
      console.error(url, options.parse, data, result.error)
    }
  })

  socket.addEventListener('error', (event) => {
    console.log(`Error on '${url}': ${event.type}`)
  })

  socket.addEventListener('close', () => {
    console.log(`Disconnected from '${url}'.`)
    onClose()
  })

  return socket
}

export const useClient = defineStore('client', () => {
  return {
    request,
    get,
    post,
    put,
    patch,
    delete: del,
    useQuery,
    useStream,
  }
})

function createQueryParameters(values: Record<string, unknown>): string {
  const keys = Object.keys(values)
  if (keys.length === 0) {
    return ''
  }

  function stringify(value: unknown): string {
    if (value == undefined) {
      return ''
    }

    if (typeof value === 'object') {
      if (typeof value?.valueOf() === 'string') {
        value = value.valueOf()
      } else {
        value = JSON.stringify(value)
      }
    }

    return String(value)
  }

  const result = new URLSearchParams()
  for (const key of keys) {
    const value = values[key]
    if (Array.isArray(value)) {
      for (const element of value) {
        if (element != undefined) {
          result.append(key, stringify(element))
        }
      }

      continue
    }

    if (value != undefined) {
      result.append(key, stringify(value))
    }
  }

  const text = result.toString()
  if (text !== '') {
    return '?' + text
  }

  return text
}

type NonUndefinedGuard<T> = T extends undefined ? never : T
type DefaultError = Register extends {
  defaultError: infer TError
}
  ? TError
  : Error

type UndefinedInitialQueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = UseQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey> & {
  initialData?: undefined
}
type DefinedInitialQueryOptions<
  TQueryFnData = unknown,
  TError = DefaultError,
  TData = TQueryFnData,
  TQueryKey extends QueryKey = QueryKey,
> = UseQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey> & {
  initialData: NonUndefinedGuard<TQueryFnData> | (() => NonUndefinedGuard<TQueryFnData>)
}

// The base signature with the default error type set to Failure, which is what every request
// in this client throws.
type UseQueryTyped = {
  <
    TQueryFnData = unknown,
    TError = Failure,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
  >(
    options: UndefinedInitialQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
    queryClient?: QueryClient,
  ): UseQueryReturnType<TData, TError>
  <
    TQueryFnData = unknown,
    TError = Failure,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
  >(
    options: DefinedInitialQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
    queryClient?: QueryClient,
  ): UseQueryDefinedReturnType<TData, TError>
  // Mirrors vue-query's own overload set, where the general signature catches calls the
  // narrowed two reject.
  /* eslint-disable @typescript-eslint/unified-signatures */
  <
    TQueryFnData = unknown,
    TError = Failure,
    TData = TQueryFnData,
    TQueryKey extends QueryKey = QueryKey,
  >(
    options: UseQueryOptions<TQueryFnData, TError, TData, TQueryFnData, TQueryKey>,
    queryClient?: QueryClient,
  ): UseQueryReturnType<TData, TError>
  /* eslint-enable @typescript-eslint/unified-signatures */
}

export const useQuery = useQueryBase as UseQueryTyped

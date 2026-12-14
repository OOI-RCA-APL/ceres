import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import { ParticleModel } from '@/api/particles'
import CWorkspaceWidgetChart from '@/components/c-workspace-widget-chart.vue'
import { fixedRange, useTimeRangeViews } from '@/time-range'
import { ChartWidgetModel } from '@/workspace/models'

/** The chart's fetches in the order it makes them, each answered when its test resolves it. */
const fetches = vi.hoisted(() => [] as ((particles: unknown[]) => void)[])
/** The filter each fetch asked with, in the same order. */
const filters = vi.hoisted(() => [] as Record<string, unknown>[])
vi.mock('@/api/engine', () => ({
  useEngine: () => ({
    components: { get: () => null, getConnection: () => null },
    particles: {
      getAll: (filter: Record<string, unknown>) => {
        filters.push(filter)
        return new Promise((resolve) => fetches.push(resolve))
      },
    },
  }),
}))

/** Hands a record to the chart's stream for its first group. */
const streamed = vi.hoisted(() => ({ receive: (_record: unknown, _stream: unknown) => {} }))
vi.mock('@/api/client', () => ({
  useClient: () => ({
    useStream: (options: { onReceive: (record: unknown, stream: unknown) => void }) => {
      streamed.receive = options.onReceive
    },
  }),
}))

vi.mock('@/workspace', () => ({
  useWorkspace: () => ({
    resolveAddress: (raw: unknown) => raw,
    resolveFilterAddress: (raw: unknown) => raw,
    resolveComponentAddress: (raw: unknown) => raw,
  }),
}))
vi.mock('@/preferences', () => ({ usePreferences: () => ({ isDark: false }) }))

/** The values a test hands the chart for its entries other than particles, by entry ID. */
const loaded = vi.hoisted(() => ({ series: null as unknown as { value: Map<string, unknown> } }))
vi.mock('@/data-loading', async () => {
  const { computed, shallowRef } = await import('vue')
  loaded.series = shallowRef(new Map())
  return {
    useDataSeries: () => ({
      series: computed(() => loaded.series.value),
      isLoading: computed(() => false),
    }),
  }
})

type SeriesOption = { id: string; type?: string; yAxisIndex?: number; data?: unknown[] }

/** What each line last held, as the chart handed it to ECharts, and its options merged. */
const lines = vi.hoisted(() => new Map<string, unknown[]>())
const options = vi.hoisted(() => ({
  series: new Map<string, SeriesOption>(),
  yAxis: [] as { name?: string }[],
}))
const Chart = defineComponent({
  setup(_props, { expose }) {
    expose({
      setOption(option: { series?: SeriesOption[]; yAxis?: { name?: string }[] }) {
        for (const series of option.series ?? []) {
          options.series.set(series.id, { ...options.series.get(series.id), ...series })
          if (series.data != null) {
            lines.set(series.id, series.data)
          }
        }

        options.yAxis = option.yAxis ?? options.yAxis
      },
      getOption: () => ({}),
    })
    return () => h('div')
  },
})

const minute = 60_000

/** A `reading` record with `value`, taken `minutesAgo` minutes ago. */
function reading(id: string, value: number, minutesAgo: number) {
  return ParticleModel.parse({
    id,
    address: '@gauge',
    timestamp: new Date(Date.now() - minutesAgo * minute).toISOString(),
    type: 'reading',
    data: { value },
  })
}

function receive(record: unknown) {
  streamed.receive(record, { id: '0', path: '/api/particles' })
}

const valueEntry = {
  id: 'value',
  source: { kind: 'particle', address: '@gauge', type: 'reading', field: 'value' },
}

/** Mounts a live chart of the last hour of `entries`, `reading` values unless given, and lets it
start its first load. */
async function render(preview = false, entries: object[] = [valueEntry]) {
  mount(CWorkspaceWidgetChart, {
    props: {
      preview,
      widget: ChartWidgetModel.parse({ id: 'chart', type: 'chart', timespan: 60 * 60, entries }),
    },
    global: {
      stubs: {
        'c-chart': Chart,
        'c-time-range': { template: '<div><slot /></div>' },
        'c-tooltip': { template: '<slot />' },
        'c-button': true,
      },
    },
  })
  await vi.advanceTimersByTimeAsync(100)
}

/** The values the `value` line draws, once the pending batch applies. */
async function drawn() {
  await vi.advanceTimersByTimeAsync(2000)
  return (lines.get('value') ?? []).map((entry) => (entry as [number, number])[1])
}

beforeEach(() => {
  vi.useFakeTimers()
  setActivePinia(createPinia())
  fetches.length = 0
  filters.length = 0
  lines.clear()
  options.series.clear()
  options.yAxis = []
  loaded.series.value = new Map()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a chart widget', () => {
  it('closes the range of a live load, which subsampling needs', async () => {
    await render()

    expect(filters[0]).toMatchObject({ subsample: 5000, before: expect.any(String) })
  })
  it('draws nothing from a load whose range changed before it answered', async () => {
    await render()
    useTimeRangeViews().get('chart')!.range = fixedRange(
      Date.now() - 30 * minute,
      Date.now() - 20 * minute,
    )!
    await flushPromises()

    fetches[0]!([reading('a', 1, 10)])

    expect(await drawn()).not.toContain(1)
  })

  it('draws a record once when the load in flight also returns it', async () => {
    await render()
    receive(reading('a', 1, 1))

    fetches[0]!([reading('a', 1, 1)])

    expect(await drawn()).toEqual([1])
  })

  it('drops a live record from before the window', async () => {
    await render()
    fetches[0]!([reading('a', 1, 10)])
    await flushPromises()

    receive(reading('b', 99, 120))

    expect(await drawn()).toEqual([1])
  })

  it('keeps a record arriving late in time order', async () => {
    await render()
    fetches[0]!([reading('a', 1, 10)])
    await flushPromises()

    receive(reading('b', 2, 5))
    receive(reading('c', 3, 20))

    expect(await drawn()).toEqual([3, 1, 2])
  })

  it('pages its settings preview apart from the workspace chart', async () => {
    await render()
    await render(true)
    const views = useTimeRangeViews()

    views.get('chart|preview')!.range = fixedRange(1, 2)!

    expect(views.get('chart')!.range.mode).toBe('live')
  })

  it('plots a record total as bars on its own axis beside particle values', async () => {
    const counted = {
      id: 'count',
      source: { kind: 'records', family: 'messages', measure: 'count', filter: {} },
    }
    loaded.series.value = new Map([
      [
        'count',
        {
          points: [{ start: Date.now() - 30 * minute, end: Date.now(), value: 7, weight: 1 }],
          available: true,
          observedAt: Date.now(),
        },
      ],
    ])
    await render(false, [valueEntry, counted])
    await vi.advanceTimersByTimeAsync(2000)

    expect(options.yAxis.map((axis) => axis.name)).toEqual(['', 'Count'])
    expect(options.series.get('count')).toMatchObject({ type: 'bar', yAxisIndex: 1 })
    expect(options.series.get('value')).toMatchObject({ type: 'line', yAxisIndex: 0 })
    expect((lines.get('count') as [number, number][]).map(([, value]) => value)).toEqual([7])
  })
})

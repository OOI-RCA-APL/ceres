import { describe, expect, it } from 'vitest'

import type { DataSource } from '@/data-sources'
import { dataEntry } from '@/data-sources'
import { dataViewRefusal, shownAs } from '@/data-views'
import { type ChartWidget, createWidget, type MeterWidget, type TableWidget } from '@/workspace'

const cpu: DataSource = { kind: 'engine', metric: 'process-cpu' }
const memory: DataSource = { kind: 'engine', metric: 'process-memory' }
const runs: DataSource = { kind: 'component', address: '@device', metric: 'runs' }

function chart(...sources: DataSource[]): ChartWidget {
  const widget = createWidget('chart') as ChartWidget
  widget.entries = sources.map((source) => dataEntry(source))
  return widget
}

function meter(source: DataSource): MeterWidget {
  const widget = createWidget('meter') as MeterWidget
  widget.source = source
  return widget
}

describe('shownAs', () => {
  it("returns a chart to its own shapes and axes after it was a table's", () => {
    const original = chart(cpu, memory)
    const [first] = original.entries
    original.seriesTypes = { [first!.id]: 'scatter' }
    original.axis = { ...original.axis, flipY: true }

    const table = shownAs(original, 'table') as TableWidget
    const back = shownAs(table, 'chart') as ChartWidget

    expect(table).toMatchObject({ id: original.id, type: 'table', entries: original.entries })
    expect(back).toMatchObject({
      type: 'chart',
      entries: original.entries,
      seriesTypes: original.seriesTypes,
      axis: { flipY: true },
    })
  })

  it("carries a meter's thresholds to its row and back", () => {
    const original = meter(cpu)
    original.errorAbove = 90

    const table = shownAs(original, 'table') as TableWidget
    const back = shownAs(table, 'meter') as MeterWidget

    expect(table.thresholds[original.id]).toMatchObject({ errorAbove: 90 })
    expect(back).toMatchObject({ source: cpu, errorAbove: 90 })
  })

  it('keeps a chosen name and gives a default one up for the new kind', () => {
    const named = { ...chart(cpu), name: 'Load' }

    expect(shownAs(named, 'table').name).toBe('Load')
    expect(shownAs(chart(cpu), 'table').name).toBe('Table')
  })
})

describe('dataViewRefusal', () => {
  it('refuses a chart a third unit and a meter a second source', () => {
    const table = shownAs(chart(cpu, memory), 'table') as TableWidget
    table.entries = [
      ...table.entries,
      dataEntry(runs),
      dataEntry({ ...runs, metric: 'run-seconds' }),
    ]

    expect(dataViewRefusal(table, 'chart')).not.toBeNull()
    expect(dataViewRefusal(chart(cpu, memory), 'meter')).not.toBeNull()
    expect(dataViewRefusal(chart(cpu), 'meter')).toBeNull()
  })
})

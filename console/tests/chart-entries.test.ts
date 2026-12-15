import { describe, expect, it } from 'vitest'

import { chartAxisIndexes, chartAxisName, chartUnitGroups } from '@/chart-entries'
import { DataEntryModel } from '@/data-sources'
import type { DataEntry } from '@/data-sources'

function field(id: string, name: string): DataEntry {
  return DataEntryModel.parse({
    id,
    source: { kind: 'particle', address: '@a', type: 'reading', field: name },
  })
}

const depth = field('e1', 'depth')
const temperature = field('e2', 'temperature')
const salinity = field('e3', 'salinity')

describe('a chart of particle fields', () => {
  it('shares one axis while no field declares a unit', () => {
    expect(chartUnitGroups([depth, temperature])).toEqual(['unknown'])
    expect([...chartAxisIndexes([depth, temperature]).values()]).toEqual([0, 0])
  })

  it('gives fields declaring different units an axis each, named by the unit', () => {
    const declared = new Map([
      ['e1', 'm'],
      ['e2', '°C'],
    ])

    const groups = chartUnitGroups([depth, temperature], declared)
    expect(groups.map(chartAxisName)).toEqual(['m', '°C'])
    expect(chartAxisIndexes([depth, temperature], declared)).toEqual(
      new Map([
        ['e1', 0],
        ['e2', 1],
      ]),
    )
  })

  it('keeps fields declaring the same unit on one axis', () => {
    const declared = new Map([
      ['e1', 'm'],
      ['e3', 'm'],
    ])

    expect(chartUnitGroups([depth, salinity], declared)).toEqual(['declared:m'])
  })

  it('puts a third unit on the right axis beside the second', () => {
    const declared = new Map([
      ['e1', 'm'],
      ['e2', '°C'],
      ['e3', 'PSU'],
    ])

    expect(chartAxisIndexes([depth, temperature, salinity], declared).get('e3')).toBe(1)
  })
})

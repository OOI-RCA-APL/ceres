import { describe, expect, it } from 'vitest'

import { reorderLanding } from '@/reorder'

// A narrow item, a wide one and a narrow one again, side by side.
const placements = [
  { start: 0, size: 40 },
  { start: 40, size: 200 },
  { start: 240, size: 40 },
]

describe('reorderLanding', () => {
  it('passes a neighbor once the leading edge covers its midpoint', () => {
    expect(reorderLanding(placements, 0, 99)).toBe(0)
    expect(reorderLanding(placements, 0, 101)).toBe(1)
  })

  it('swaps a wide item past a narrow one at the same overlap as the reverse', () => {
    expect(reorderLanding(placements, 1, 19)).toBe(1)
    expect(reorderLanding(placements, 1, 21)).toBe(2)
    expect(reorderLanding(placements, 1, -19)).toBe(1)
    expect(reorderLanding(placements, 1, -21)).toBe(0)
  })

  it('passes several neighbors in one travel', () => {
    expect(reorderLanding(placements, 2, -230)).toBe(0)
  })
})

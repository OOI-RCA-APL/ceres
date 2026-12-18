import { describe, expect, it } from 'vitest'

import { displayDuration, duration, utc } from '@/time'

describe('utc', () => {
  it('converts microsecond precision to millisecond precision', () => {
    const value = utc('2000-01-01T00:10:10.855759Z')

    expect(value.isValid()).toBe(true)
    expect(value.millisecond()).toBe(855)
    expect(value.valueOf()).not.toBe(utc('2000-01-01T00:10:10Z').valueOf())
  })
})

describe('duration', () => {
  it('reports an unparsable duration as invalid', () => {
    expect(duration('invalid').isValid()).toBe(false)
  })

  it('accepts a duration input', () => {
    expect(duration(duration(5, 'seconds')).asSeconds()).toBe(5)
  })
})

describe('displayDuration', () => {
  it('names one unit in the singular, whatever the decimals', () => {
    expect(displayDuration(3600, { decimals: 0 })).toBe('1 hour')
    expect(displayDuration(3600, { decimals: 0, hideOne: true })).toBe('hour')
    expect(displayDuration(7200, { decimals: 0 })).toBe('2 hours')
  })
})

import { describe, expect, it } from 'vitest'

import { setupCodeDigit, setupCodeDigits } from '@/setup-code'

describe('setup codes', () => {
  it('read a code written any way as its digits', () => {
    for (const written of ['K7QM-2X9T', 'k7qm2x9t', ' k7qm 2x9t ', 'K7QM-2X9T-EXTRA']) {
      expect(setupCodeDigits(written)).toBe('K7QM2X9T')
    }
  })

  it('read lookalike letters as the digits they resemble', () => {
    expect(setupCodeDigits('OoIiLl')).toBe('001111')
  })

  it('refuse characters no code holds', () => {
    for (const character of ['U', 'u', '-', ' ', 'é', '']) {
      expect(setupCodeDigit(character)).toBe('')
    }
  })
})

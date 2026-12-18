import { describe, expect, it } from 'vitest'

import { labeledEnum, schemaChoices } from '@/schema-form'

describe('schemaChoices', () => {
  it('reads every enum value as words', () => {
    expect(schemaChoices({ enum: ['pan_left', 'pan-right', 'tiltUp', 7, true] })).toEqual([
      { value: 'pan_left', label: 'Pan Left' },
      { value: 'pan-right', label: 'Pan Right' },
      { value: 'tiltUp', label: 'Tilt Up' },
      { value: 7, label: '7' },
      { value: true, label: 'true' },
    ])
  })

  it('takes an explicit label over the words', () => {
    expect(schemaChoices(labeledEnum({ webrtc: 'WebRTC', http: 'HTTP' }))).toEqual([
      { value: 'webrtc', label: 'WebRTC' },
      { value: 'http', label: 'HTTP' },
    ])
  })

  it("takes each const member's title", () => {
    const schema = { oneOf: [{ const: 'a1', title: 'First' }, { const: 'b2' }] }

    expect(schemaChoices(schema)).toEqual([
      { value: 'a1', label: 'First' },
      { value: 'b2', label: 'B2' },
    ])
  })

  it('finds no choices in a union of types', () => {
    expect(schemaChoices({ anyOf: [{ type: 'string' }, { const: 'b2' }] })).toBeNull()
    expect(schemaChoices({ type: 'string' })).toBeNull()
  })
})

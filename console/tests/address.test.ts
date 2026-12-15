import { describe, expect, it } from 'vitest'

import { AddressModel, AddressSelector, AddressSelectorModel } from '@/api/address'

/** Whether the selector picks out each address, as a readable list. */
function selected(selector: string, addresses: string[]): string[] {
  const parsed = new AddressSelector(selector)
  return addresses.filter((address) => parsed.selects(address))
}

const everything = ['@', '@abc', '@abc.cde', '@abc.cde.efg', '@cde']
const components = ['@abc', '@abc.cde', '@abc.cde.efg', '@cde']

describe('AddressSelector.selects', () => {
  it('takes a literal address alone', () => {
    expect(selected('@abc', everything)).toEqual(['@abc'])
  })

  it('takes a component and its descendants for all', () => {
    expect(selected('@abc:all', everything)).toEqual(['@abc', '@abc.cde', '@abc.cde.efg'])
  })

  it('leaves the component out for descendants', () => {
    expect(selected('@abc:descendants', everything)).toEqual(['@abc.cde', '@abc.cde.efg'])
  })

  it('reaches one level down for children', () => {
    expect(selected('@abc:children', everything)).toEqual(['@abc.cde'])
  })

  it('reaches the engine and every component for the engine with all', () => {
    expect(selected('@:all', everything)).toEqual(everything)
  })

  it('reaches every component for the engine with descendants', () => {
    expect(selected('@:descendants', everything)).toEqual(components)
  })

  it('reaches the top level alone for the engine with children', () => {
    expect(selected('@:children', everything)).toEqual(['@abc', '@cde'])
  })

  it('takes the engine alone when named', () => {
    expect(selected('@', everything)).toEqual(['@'])
  })

  it('takes any segment of several', () => {
    expect(selected('@cde|@abc:children', everything)).toEqual(['@abc.cde', '@cde'])
  })

  it('does not mistake a shared prefix for a descendant', () => {
    expect(selected('@abc:all', ['@abcd', '@abcd.efg'])).toEqual([])
  })
})

describe('stored addresses', () => {
  it('read the old engine address as `@`', () => {
    expect(AddressModel.parse('~').toString()).toBe('@')
    expect(AddressSelectorModel.parse('~:all|@abc').toString()).toBe('@:all|@abc')
    expect(AddressSelectorModel.parse('@abc|~:descendants').toString()).toBe('@abc|@:descendants')
  })
})

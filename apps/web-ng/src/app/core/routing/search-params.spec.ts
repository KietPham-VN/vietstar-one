import { describe, expect, it } from 'vitest'
import { definedOnly, optionalBoolean, optionalEnum, optionalString } from './search-params'

describe('search-parameter validators', () => {
  it('keep well-formed values and drop the rest', () => {
    expect(optionalString('kệ')).toBe('kệ')
    expect(optionalString(42)).toBeUndefined()
    expect(optionalString('x'.repeat(101), 100)).toBeUndefined()
    expect(optionalBoolean(true)).toBe(true)
    // Router query parameters are strings: 'true' and 'false' are the only booleans (legacy TanStack Router parsed JSON).
    expect(optionalBoolean('true')).toBe(true)
    expect(optionalBoolean('yes')).toBeUndefined()
    expect(optionalEnum(['new', 'used'], 'used')).toBe('used')
    expect(optionalEnum(['new', 'used'], 'broken')).toBeUndefined()
  })

  it('leaves no undefined keys behind', () => {
    expect(definedOnly({ q: 'grinder', status: undefined })).toStrictEqual({ q: 'grinder' })
  })
})

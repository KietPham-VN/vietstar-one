import type { TFunction } from 'i18next'
import { describe, expect, it } from 'vitest'
import { choiceError, lengthError, priceError, slugError, specificationsError } from './product-validation'

const t = ((key: string, options?: Record<string, unknown>) => (options ? `${key} ${JSON.stringify(options)}` : key)) as unknown as TFunction

describe('product validation', () => {
  it('counts characters, not UTF-16 units, after trimming', () => {
    expect(lengthError('  ab  ', 2, t)).toBeUndefined()
    expect(lengthError('🙂🙂', 2, t)).toBeUndefined()
    expect(lengthError('abc', 2, t)).toBe('catalog.validation.tooLong {"max":2}')
    expect(lengthError('   ', 10, t, true)).toBe('validation.required')
    expect(lengthError('', 10, t)).toBeUndefined()
  })

  it('accepts slugs of 3 to 120 lowercase letters, digits and single hyphens', () => {
    expect(slugError('may-pha-espresso', t)).toBeUndefined()
    expect(slugError('', t)).toBe('validation.required')
    expect(slugError('ab', t)).toBe('catalog.validation.slug')
    expect(slugError('a'.repeat(121), t)).toBe('catalog.validation.slug')
    expect(slugError('Có-dấu', t)).toBe('catalog.validation.slug')
  })

  it('checks prices and required choices', () => {
    expect(priceError('', t)).toBeUndefined()
    expect(priceError('12.500.000', t)).toBeUndefined()
    expect(priceError('abc', t)).toBe('catalog.validation.price')
    expect(choiceError('', t)).toBe('validation.required')
    expect(choiceError('grinder', t)).toBeUndefined()
  })

  it('needs both halves of a specification, each within its limit', () => {
    expect(specificationsError([], t)).toBeUndefined()
    expect(specificationsError([{ label: 'Công suất', value: '1500 W' }], t)).toBeUndefined()
    expect(specificationsError([{ label: 'Công suất', value: ' ' }], t)).toBe('catalog.validation.specIncomplete')
    expect(specificationsError([{ label: 'x'.repeat(81), value: 'y' }], t)).toBe('catalog.validation.tooLong {"max":300}')
    expect(specificationsError([{ label: 'x', value: 'y'.repeat(301) }], t)).toBe('catalog.validation.tooLong {"max":300}')
  })
})

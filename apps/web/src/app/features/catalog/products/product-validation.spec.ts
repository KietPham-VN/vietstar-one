import { describe, expect, it } from 'vitest'
import { choiceError, lengthError, priceError, slugError, specificationsError } from './product-validation'

describe('product validation', () => {
  it('counts characters, not UTF-16 units, after trimming', () => {
    expect(lengthError('  ab  ', 2)).toBeUndefined()
    expect(lengthError('🙂🙂', 2)).toBeUndefined()
    expect(lengthError('abc', 2)).toBe('Tối đa 2 ký tự.')
    expect(lengthError('   ', 10, true)).toBe('Vui lòng nhập trường này.')
    expect(lengthError('', 10)).toBeUndefined()
  })

  it('accepts slugs of 3 to 120 lowercase letters, digits and single hyphens', () => {
    expect(slugError('may-pha-espresso')).toBeUndefined()
    expect(slugError('')).toBe('Vui lòng nhập trường này.')
    expect(slugError('ab')).toBe('Địa chỉ trang gồm 3–120 ký tự: chữ thường không dấu, chữ số, nối bằng dấu gạch ngang.')
    expect(slugError('a'.repeat(121))).toBe('Địa chỉ trang gồm 3–120 ký tự: chữ thường không dấu, chữ số, nối bằng dấu gạch ngang.')
    expect(slugError('Có-dấu')).toBe('Địa chỉ trang gồm 3–120 ký tự: chữ thường không dấu, chữ số, nối bằng dấu gạch ngang.')
  })

  it('checks prices and required choices', () => {
    expect(priceError('')).toBeUndefined()
    expect(priceError('12.500.000')).toBeUndefined()
    expect(priceError('abc')).toBe('Giá phải là số nguyên VND từ 0 đến 1.000.000.000.000.')
    expect(choiceError('')).toBe('Vui lòng nhập trường này.')
    expect(choiceError('grinder')).toBeUndefined()
  })

  it('needs both halves of a specification, each within its limit', () => {
    expect(specificationsError([])).toBeUndefined()
    expect(specificationsError([{ label: 'Công suất', value: '1500 W' }])).toBeUndefined()
    expect(specificationsError([{ label: 'Công suất', value: ' ' }])).toBe('Nhập đủ tên và giá trị cho mỗi thông số.')
    expect(specificationsError([{ label: 'x'.repeat(81), value: 'y' }])).toBe('Tên thông số tối đa 80 ký tự.')
    expect(specificationsError([{ label: 'x', value: 'y'.repeat(301) }])).toBe('Giá trị tối đa 300 ký tự.')
  })
})

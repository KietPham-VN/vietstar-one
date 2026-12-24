import { describe, expect, it } from 'vitest'
import { foldText, matchesOption, matchesText } from './search-text'

describe('search text', () => {
  it('ignores case and Vietnamese diacritics', () => {
    expect(foldText('Đặt giá riêng')).toBe('dat gia rieng')
    expect(matchesText('Nhập kho', 'nhap kho')).toBe(true)
    expect(matchesText('Đánh dấu món hết hàng', 'HẾT hàng')).toBe(true)
  })

  it('finds every word typed, anywhere in the label', () => {
    expect(matchesText('Đặt đơn vị nhập của nguyên liệu', 'lieu nhap')).toBe(true)
    expect(matchesText('Nhập kho', 'nhap ban')).toBe(false)
    expect(matchesText('Nhập kho', '  ')).toBe(true)
  })

  it('filters the options of a select by their label', () => {
    expect(matchesOption('quan', { nzLabel: 'Q1 · Quận 1' })).toBe(true)
    expect(matchesOption('quan', { nzLabel: null })).toBe(false)
  })
})

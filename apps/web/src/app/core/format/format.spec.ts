import { fromJson } from '@bufbuild/protobuf'
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { ProductCategory, ProductCondition, ProductStatus, ProductSummarySchema } from '@vietstar/api-client/catalog'
import { describe, expect, it } from 'vitest'
import { categoryLabel, conditionLabel, formatPrice, statusLabel } from '../catalog/catalog'
import { BUSINESS_TIME_ZONE, formatFileSize, formatTimestamp, initials } from './format'

describe('Vietnamese formatting', () => {
  it('formats whole VND, including zero, and distinguishes an absent price', () => {
    expect(formatPrice(undefined)).toBe('Liên hệ báo giá')
    expect(formatPrice(0n)).toBe(
      new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(0n),
    )
    expect(formatPrice(12_500_000n).replace(/\s/g, ' ')).toBe('12.500.000 ₫')
  })

  it('uses day/month/year and 24-hour local time', () => {
    const value = timestampFromDate(new Date(2026, 11, 13, 8, 5))
    expect(timestampDate(value).getHours()).toBe(8)
    expect(formatTimestamp(value)).toBe('13/12/2026 08:05')
    expect(formatTimestamp(undefined)).toBe('—')
  })

  it('shows a time in the business zone whatever the zone of the device', () => {
    const shown = (at: string) => formatTimestamp(timestampFromDate(new Date(at)), BUSINESS_TIME_ZONE)
    // The last instant of 23 December in Vietnam and the first of the 24th.
    expect(shown('2026-12-23T16:59:59.999Z')).toBe('23/12/2026 23:59')
    expect(shown('2026-12-23T17:00:00Z')).toBe('24/12/2026 00:00')
  })

  it('uses Vietnamese decimal separators for file sizes', () => {
    expect(formatFileSize(2.5 * 1024 * 1024).replace(/\s/g, ' ')).toBe('2,5 MB')
    expect(formatFileSize(850 * 1024).replace(/\s/g, ' ')).toBe('850 kB')
  })

  it('keeps Vietnamese labels and fallbacks for unspecified and future enum values', () => {
    expect(categoryLabel(ProductCategory.GRINDER)).toBe('Máy xay cà phê')
    expect(conditionLabel(ProductCondition.NEW)).toBe('Mới')
    expect(statusLabel(ProductStatus.PUBLISHED)).toBe('Đang hiển thị')
    // A value added to the protocol later arrives as a number the generated enum does not name.
    const future = fromJson(ProductSummarySchema, { category: 999, condition: 999, status: 999 })
    expect(categoryLabel(future.category)).toBe('Chưa phân loại')
    expect(conditionLabel(future.condition)).toBe('Chưa xác định')
    expect(statusLabel(future.status)).toBe('Không xác định')
  })

  it('takes avatar initials from the last two words of a name', () => {
    expect(initials('Nguyễn Văn An')).toBe('VA')
    expect(initials('  admin ')).toBe('A')
    expect(initials('')).toBe('?')
  })
})

import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { ProductCategory, ProductCondition, ProductStatus } from '@vietstar/api-client/catalog'
import { describe, expect, it } from 'vitest'
import { categoryLabel, conditionLabel, formatPrice, statusLabel } from '../catalog/catalog'
import { formatFileSize, formatTimestamp } from './format'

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

  it('uses Vietnamese decimal separators for file sizes', () => {
    expect(formatFileSize(2.5 * 1024 * 1024).replace(/\s/g, ' ')).toBe('2,5 MB')
    expect(formatFileSize(850 * 1024).replace(/\s/g, ' ')).toBe('850 kB')
  })

  it('keeps Vietnamese labels and fallbacks for unspecified and future enum values', () => {
    expect(categoryLabel(ProductCategory.GRINDER)).toBe('Máy xay cà phê')
    expect(conditionLabel(ProductCondition.NEW)).toBe('Mới')
    expect(statusLabel(ProductStatus.PUBLISHED)).toBe('Đang hiển thị')
    expect(categoryLabel(999 as ProductCategory)).toBe('Chưa phân loại')
    expect(conditionLabel(999 as ProductCondition)).toBe('Chưa xác định')
    expect(statusLabel(999 as ProductStatus)).toBe('Không xác định')
  })
})

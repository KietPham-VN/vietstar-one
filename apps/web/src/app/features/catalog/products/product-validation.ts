import { parsePrice, SLUG_PATTERN } from '../../../core/catalog/catalog'
import type { ProductFormValues } from './product-form-values'

/**
 * Field limits in characters (Unicode scalar values), as the server's
 * catalog domain checks them. The form validates for quick feedback; the
 * server remains the authority.
 */
export const PRODUCT_LIMITS = {
  name: 200,
  slugMin: 3,
  slug: 120,
  brand: 100,
  model: 100,
  summary: 300,
  description: 10_000,
  specLabel: 80,
  specValue: 300,
} as const

const length = (value: string) => Array.from(value).length

/** Too long after trimming, or blank when `required`. */
export function lengthError(value: string, max: number, required = false): string | undefined {
  const trimmed = value.trim()
  if (required && !trimmed) return 'Vui lòng nhập trường này.'
  return length(trimmed) > max ? `Tối đa ${max} ký tự.` : undefined
}

export function slugError(value: string): string | undefined {
  const slug = value.trim()
  if (!slug) return 'Vui lòng nhập trường này.'
  return slug.length < PRODUCT_LIMITS.slugMin || slug.length > PRODUCT_LIMITS.slug || !SLUG_PATTERN.test(slug)
    ? 'Slug gồm 3–120 ký tự: chữ thường không dấu, chữ số, nối bằng dấu gạch ngang.'
    : undefined
}

export function priceError(value: string): string | undefined {
  return parsePrice(value) === null ? 'Giá phải là số nguyên VND từ 0 đến 1.000.000.000.000.' : undefined
}

export function choiceError(value: string): string | undefined {
  return value ? undefined : 'Vui lòng nhập trường này.'
}

/** Every row needs both a label and a value, each within its limit. */
export function specificationsError(rows: ProductFormValues['specifications']): string | undefined {
  if (rows.some(({ label, value }) => Boolean(label.trim()) !== Boolean(value.trim()))) {
    return 'Nhập đủ tên và giá trị cho mỗi thông số.'
  }
  if (rows.some(({ label, value }) => length(label.trim()) > PRODUCT_LIMITS.specLabel || length(value.trim()) > PRODUCT_LIMITS.specValue)) {
    return `Tối đa ${PRODUCT_LIMITS.specValue} ký tự.`
  }
  return undefined
}

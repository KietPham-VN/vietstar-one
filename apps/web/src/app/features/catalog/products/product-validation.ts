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
    ? 'Địa chỉ trang gồm 3–120 ký tự: chữ thường không dấu, chữ số, nối bằng dấu gạch ngang.'
    : undefined
}

export function priceError(value: string): string | undefined {
  return parsePrice(value) === null ? 'Giá phải là số nguyên VND từ 0 đến 1.000.000.000.000.' : undefined
}

export function choiceError(value: string): string | undefined {
  return value ? undefined : 'Vui lòng nhập trường này.'
}

/** What is wrong with a row, and with which part of it: it needs both a label and a value, each within its limit. */
export function specificationProblem(
  row: ProductFormValues['specifications'][number],
): { part: 'label' | 'value'; message: string } | undefined {
  const label = length(row.label.trim())
  const value = length(row.value.trim())
  if ((label === 0) !== (value === 0)) {
    return { part: label === 0 ? 'label' : 'value', message: 'Nhập đủ tên và giá trị cho mỗi thông số.' }
  }
  if (label > PRODUCT_LIMITS.specLabel) return { part: 'label', message: `Tên thông số tối đa ${PRODUCT_LIMITS.specLabel} ký tự.` }
  if (value > PRODUCT_LIMITS.specValue) return { part: 'value', message: `Giá trị tối đa ${PRODUCT_LIMITS.specValue} ký tự.` }
  return undefined
}

/** The problem of the first row that has one. */
export function specificationsError(rows: ProductFormValues['specifications']): string | undefined {
  return rows.map(specificationProblem).find(Boolean)?.message
}

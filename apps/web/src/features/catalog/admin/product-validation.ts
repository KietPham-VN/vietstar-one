import type { TFunction } from 'i18next'
import { parsePrice, SLUG_PATTERN } from '../../../lib/catalog'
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

const length = (value: string) => [...value].length

/** Too long after trimming, or blank when `required`. */
export function lengthError(value: string, max: number, t: TFunction, required = false): string | undefined {
  const trimmed = value.trim()
  if (required && !trimmed) return t('validation.required')
  return length(trimmed) > max ? t('catalog.validation.tooLong', { max }) : undefined
}

export function slugError(value: string, t: TFunction): string | undefined {
  const slug = value.trim()
  if (!slug) return t('validation.required')
  return slug.length < PRODUCT_LIMITS.slugMin || slug.length > PRODUCT_LIMITS.slug || !SLUG_PATTERN.test(slug)
    ? t('catalog.validation.slug')
    : undefined
}

export function priceError(value: string, t: TFunction): string | undefined {
  return parsePrice(value) === null ? t('catalog.validation.price') : undefined
}

export function choiceError(value: string, t: TFunction): string | undefined {
  return value ? undefined : t('validation.required')
}

/** Every row needs both a label and a value, each within its limit. */
export function specificationsError(rows: ProductFormValues['specifications'], t: TFunction): string | undefined {
  if (rows.some(({ label, value }) => Boolean(label.trim()) !== Boolean(value.trim()))) {
    return t('catalog.validation.specIncomplete')
  }
  if (rows.some(({ label, value }) => length(label.trim()) > PRODUCT_LIMITS.specLabel || length(value.trim()) > PRODUCT_LIMITS.specValue)) {
    return t('catalog.validation.tooLong', { max: PRODUCT_LIMITS.specValue })
  }
  return undefined
}

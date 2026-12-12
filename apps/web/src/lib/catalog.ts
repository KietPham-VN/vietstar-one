import { ProductCategory, ProductCondition, ProductStatus, type SiteContact } from '@vietstar/api-client/catalog'
import type { TFunction } from 'i18next'
import { localeFor } from './format'

/** URL and translation codes for the protobuf enums (matching the server's codes). */
export const CATEGORY_CODES = {
  espresso_machine: ProductCategory.ESPRESSO_MACHINE,
  grinder: ProductCategory.GRINDER,
  brewer: ProductCategory.BREWER,
  water_treatment: ProductCategory.WATER_TREATMENT,
  accessory: ProductCategory.ACCESSORY,
  spare_part: ProductCategory.SPARE_PART,
} as const
export type CategoryCode = keyof typeof CATEGORY_CODES
export const CATEGORY_LIST = Object.keys(CATEGORY_CODES) as CategoryCode[]

export const CONDITION_CODES = {
  new: ProductCondition.NEW,
  refurbished: ProductCondition.REFURBISHED,
  used: ProductCondition.USED,
} as const
export type ConditionCode = keyof typeof CONDITION_CODES
export const CONDITION_LIST = Object.keys(CONDITION_CODES) as ConditionCode[]

export const STATUS_CODES = {
  draft: ProductStatus.DRAFT,
  published: ProductStatus.PUBLISHED,
  archived: ProductStatus.ARCHIVED,
} as const
export type StatusCode = keyof typeof STATUS_CODES
export const STATUS_LIST = Object.keys(STATUS_CODES) as StatusCode[]

function codeOf<T extends Record<string, number>>(codes: T, value: number): keyof T | undefined {
  return (Object.keys(codes) as (keyof T)[]).find((key) => codes[key] === value)
}

export function categoryCode(value: ProductCategory): CategoryCode | undefined {
  return codeOf(CATEGORY_CODES, value)
}

export function conditionCode(value: ProductCondition): ConditionCode | undefined {
  return codeOf(CONDITION_CODES, value)
}

export function categoryLabel(value: ProductCategory, t: TFunction): string {
  return t(`catalog.category.${categoryCode(value) ?? 'unspecified'}`)
}

export function conditionLabel(value: ProductCondition, t: TFunction): string {
  return t(`catalog.condition.${conditionCode(value) ?? 'unspecified'}`)
}

export function statusLabel(value: ProductStatus, t: TFunction): string {
  return t(`catalog.status.${codeOf(STATUS_CODES, value) ?? 'unspecified'}`)
}

/** `12.500.000 ₫`, or the "price on request" text when no price is set. */
export function formatPrice(price: bigint | undefined, language: string, t: TFunction): string {
  if (price === undefined) return t('site.product.priceOnRequest')
  return new Intl.NumberFormat(localeFor(language), { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(price)
}

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const MAX_PRICE_VND = 1_000_000_000_000n
export const MAX_PHOTOS = 12
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/** Suggests a slug from a product name: Vietnamese diacritics removed, words joined by hyphens. */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120)
    .replace(/-+$/, '')
}

/** Parses a whole-VND price field; `null` means invalid, `undefined` means empty. */
export function parsePrice(value: string): bigint | undefined | null {
  const digits = value.replace(/[\s.,]/g, '')
  if (digits === '') return undefined
  if (!/^\d+$/.test(digits)) return null
  const price = BigInt(digits)
  return price <= MAX_PRICE_VND ? price : null
}

/** Splits plain-text descriptions into paragraphs at blank lines. */
export function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

export function hasContact(contact: SiteContact | undefined): contact is SiteContact {
  return Boolean(contact && (contact.companyName || contact.phone || contact.email || contact.address || contact.businessHours))
}

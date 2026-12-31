import { ProductCategory, ProductCondition, ProductStatus, type SiteContact } from '@vietstar/api-client/catalog'
import {
  CATEGORY_KEYS,
  CATEGORY_LABELS,
  type CategoryCode,
  CONDITION_KEYS,
  CONDITION_LABELS,
  type ConditionCode,
  PRODUCT_STATUS_LABELS,
  STATUS_KEYS,
  type StatusCode,
} from './catalog-codes'
import { trimTrailing } from '../format/text'

export type { CategoryCode, ConditionCode, StatusCode }

/** URL codes for the protobuf enums (matching the server's codes). */
export const CATEGORY_CODES = {
  espresso_machine: ProductCategory.ESPRESSO_MACHINE,
  grinder: ProductCategory.GRINDER,
  brewer: ProductCategory.BREWER,
  water_treatment: ProductCategory.WATER_TREATMENT,
  accessory: ProductCategory.ACCESSORY,
  spare_part: ProductCategory.SPARE_PART,
} as const satisfies Record<CategoryCode, ProductCategory>
export const CATEGORY_LIST: readonly CategoryCode[] = CATEGORY_KEYS

export const CONDITION_CODES = {
  new: ProductCondition.NEW,
  refurbished: ProductCondition.REFURBISHED,
  used: ProductCondition.USED,
} as const satisfies Record<ConditionCode, ProductCondition>
export const CONDITION_LIST: readonly ConditionCode[] = CONDITION_KEYS

export const STATUS_CODES = {
  draft: ProductStatus.DRAFT,
  published: ProductStatus.PUBLISHED,
  archived: ProductStatus.ARCHIVED,
} as const satisfies Record<StatusCode, ProductStatus>
export const STATUS_LIST: readonly StatusCode[] = STATUS_KEYS

function codeOf<K extends string>(codes: Record<K, number>, value: number): K | undefined {
  return (Object.keys(codes) as K[]).find((key) => codes[key] === value)
}

export function categoryCode(value: ProductCategory): CategoryCode | undefined {
  return codeOf(CATEGORY_CODES, value)
}

export function conditionCode(value: ProductCondition): ConditionCode | undefined {
  return codeOf(CONDITION_CODES, value)
}

export function statusCode(value: ProductStatus): StatusCode | undefined {
  return codeOf(STATUS_CODES, value)
}

export function categoryLabel(value: ProductCategory): string {
  return CATEGORY_LABELS[categoryCode(value) ?? 'unspecified']
}

export function conditionLabel(value: ProductCondition): string {
  return CONDITION_LABELS[conditionCode(value) ?? 'unspecified']
}

export function statusLabel(value: ProductStatus): string {
  return PRODUCT_STATUS_LABELS[statusCode(value) ?? 'unspecified']
}

/** `12.500.000 ₫`, or the "price on request" text when no price is set. */
export function formatPrice(price: bigint | undefined): string {
  if (price === undefined) return 'Liên hệ báo giá'
  return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 }).format(price)
}

export const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/
const MAX_PRICE_VND = 1_000_000_000_000n
export const MAX_PHOTOS = 12
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024
export const ACCEPTED_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/** Suggests a slug from a product name: Vietnamese diacritics removed, words joined by hyphens. */
export function slugify(name: string): string {
  const words = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
  return trimTrailing(trimTrailing(words, '-').slice(0, 120), '-')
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
  return Boolean(
    contact && (contact.companyName || contact.phone || contact.zaloPhone || contact.email || contact.address || contact.businessHours),
  )
}

/** `tel:` link for a phone number as staff typed it. */
export function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`
}

/** Zalo chat link for the number registered with Zalo. */
export function zaloHref(phone: string): string {
  return `https://zalo.me/${phone.replace(/\D/g, '')}`
}

/** Longest side of the stored thumbnail rendition (see the catalog media module). */
const THUMBNAIL_EDGE = 480

/**
 * `srcset` over the WebP renditions, which every browser the site supports can show. A photograph that has none yet
 * offers its two JPEGs: small slots load the thumbnail and large or high-density screens the display rendition.
 * Widths are those of the stored files.
 */
export function imageSrcSet(image: {
  thumbnailUrl: string
  displayUrl: string
  width: number
  height: number
  webp: readonly { url: string; width: number }[]
}): string {
  if (image.webp.length > 0) return image.webp.map(({ url, width }) => `${url} ${width}w`).join(', ')
  const scale = Math.min(1, THUMBNAIL_EDGE / Math.max(image.width, image.height, 1))
  const thumbnailWidth = Math.max(1, Math.round(image.width * scale))
  if (thumbnailWidth >= image.width) return `${image.displayUrl} ${image.width}w`
  return `${image.thumbnailUrl} ${thumbnailWidth}w, ${image.displayUrl} ${image.width}w`
}

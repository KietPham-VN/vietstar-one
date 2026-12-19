import type { Product, SiteContact } from '@vietstar/api-client/catalog'
import { ProductCondition } from '@vietstar/api-client/catalog'
import { CATEGORY_LABELS, type CategoryCode } from '../../core/catalog/catalog-codes'
import { categoryLabel, conditionLabel } from '../../core/catalog/catalog'
import { trimTrailing } from '../../core/format/text'
import type { PageMeta } from '../../core/seo/document-meta'

// Page metadata of the public website, the same titles, descriptions,
// canonical addresses and structured data the legacy server renderer wrote
// (213da57:apps/server/src/website/render/{mod,pages,product}.rs).

/** Characters of a meta description. */
const DESCRIPTION_LIMIT = 160

/** The company name staff entered, or the default brand. */
export function siteNameOf(contact: SiteContact | undefined): string {
  return contact?.companyName || 'Vietstar'
}

/**
 * Collapses whitespace and shortens to `limit` characters at a word
 * boundary, with an ellipsis: a port of the renderer's `excerpt`, including
 * its byte-offset comparison for the last space.
 */
export function excerpt(text: string, limit: number): string {
  const flat = text.split(/\s+/).filter(Boolean).join(' ')
  const characters = Array.from(flat)
  if (characters.length <= limit) return flat
  const cut = characters.slice(0, limit - 1).join('')
  const space = cut.lastIndexOf(' ')
  const spaceByte = space < 0 ? -1 : new TextEncoder().encode(cut.slice(0, space)).length
  const trimmed = space >= 0 && spaceByte > Math.floor(limit / 2) ? cut.slice(0, space) : cut
  return `${trimTrailing(trimmed, ',.;: ')}…`
}

/** "12.500.000 ₫", or the price-on-request label (the renderer's `price_label`). */
export function priceLabel(price: bigint | undefined): string {
  if (price === undefined) return 'Liên hệ báo giá'
  const digits = (price < 0n ? -price : price).toString()
  let grouped = ''
  for (let index = 0; index < digits.length; index++) {
    if (index > 0 && (digits.length - index) % 3 === 0) grouped += '.'
    grouped += digits.charAt(index)
  }
  return `${price < 0n ? '-' : ''}${grouped} ₫`
}

function conditionSchema(condition: ProductCondition): string {
  switch (condition) {
    case ProductCondition.REFURBISHED:
      return 'https://schema.org/RefurbishedCondition'
    case ProductCondition.USED:
      return 'https://schema.org/UsedCondition'
    default:
      return 'https://schema.org/NewCondition'
  }
}

/** Organization structured data; only once staff entered a company name. */
export function organization(contact: SiteContact | undefined, origin: string): object[] {
  if (!contact?.companyName) return []
  const org: Record<string, string> = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: contact.companyName,
    url: `${origin}/`,
  }
  if (contact.phone) org['telephone'] = contact.phone
  if (contact.email) org['email'] = contact.email
  if (contact.address) org['address'] = contact.address.split(/\s+/).filter(Boolean).join(' ')
  return [org]
}

export function homeMeta(contact: SiteContact | undefined, cover: PageMeta['image'] | undefined, origin: string): PageMeta {
  const name = siteNameOf(contact)
  return {
    title: `${name} – Thiết bị pha chế cà phê`,
    description: `${name}: máy pha espresso, máy xay, thiết bị pha thủ công, lọc nước, phụ kiện và linh kiện cho quán cà phê và doanh nghiệp.`,
    canonicalPath: '/',
    image: cover,
    jsonLd: organization(contact, origin),
    siteName: name,
  }
}

/** The catalog. A search is never indexed; a category filter is its own canonical page. */
export function productsMeta(contact: SiteContact | undefined, category: CategoryCode | undefined, searching: boolean): PageMeta {
  const name = siteNameOf(contact)
  const label = category ? CATEGORY_LABELS[category] : undefined
  const listPath = category ? `/products?category=${category}` : '/products'
  return {
    title: `${label ?? 'Danh mục sản phẩm'} | ${name}`,
    description: label
      ? `${label} tại ${name}: hình ảnh, thông số, tình trạng và giá.`
      : `Thiết bị và phụ kiện pha chế cà phê tại ${name}: hình ảnh, thông số, tình trạng và giá.`,
    canonicalPath: searching ? null : listPath,
    siteName: name,
  }
}

export function contactMeta(contact: SiteContact | undefined, origin: string): PageMeta {
  const name = siteNameOf(contact)
  const phone = contact?.phone ? ` Điện thoại: ${contact.phone}.` : ''
  const address = contact?.address ? ` Địa chỉ: ${contact.address}.` : ''
  return {
    title: `Liên hệ | ${name}`,
    description: excerpt(`Liên hệ ${name} để được tư vấn thiết bị pha chế cà phê.${phone}${address}`, DESCRIPTION_LIMIT),
    canonicalPath: '/contact',
    jsonLd: organization(contact, origin),
    siteName: name,
  }
}

export function productNotFoundMeta(contact: SiteContact | undefined): PageMeta {
  const name = siteNameOf(contact)
  return {
    title: `Không tìm thấy sản phẩm | ${name}`,
    description: 'Sản phẩm này không tồn tại hoặc không còn hiển thị.',
    canonicalPath: null,
    siteName: name,
  }
}

export function productMeta(contact: SiteContact | undefined, product: Product, origin: string): PageMeta {
  const name = siteNameOf(contact)
  const path = `/products/${product.slug}`
  const url = `${origin}${path}`
  const category = categoryLabel(product.category)
  const condition = conditionLabel(product.condition)
  const identity = [product.brand, product.model].filter(Boolean).join(' ')
  // What the page says first: the summary, else the description, else the facts staff entered.
  const lead = product.summary || product.description || [category, identity, condition].filter(Boolean).join(', ')
  const data: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    url,
  }
  if (lead) data['description'] = excerpt(lead, 5000)
  if (product.images.length > 0) data['image'] = product.images.map((image) => `${origin}${image.displayUrl}`)
  if (product.brand) data['brand'] = { '@type': 'Brand', name: product.brand }
  if (product.model) data['model'] = product.model
  data['category'] = category
  if (product.priceVnd !== undefined) {
    data['offers'] = {
      '@type': 'Offer',
      price: Number(product.priceVnd),
      priceCurrency: 'VND',
      url,
      itemCondition: conditionSchema(product.condition),
    }
  }
  const breadcrumbs = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Sản phẩm', item: `${origin}/products` },
      { '@type': 'ListItem', position: 2, name: product.name, item: url },
    ],
  }
  const first = product.images[0]
  return {
    title: identity === '' || product.name.includes(identity) ? `${product.name} | ${name}` : `${product.name} – ${identity} | ${name}`,
    description: excerpt(`${lead} Tình trạng: ${condition}. Giá: ${priceLabel(product.priceVnd)}.`, DESCRIPTION_LIMIT),
    canonicalPath: path,
    image: first ? { url: first.displayUrl, alt: first.altText, width: first.width, height: first.height } : undefined,
    jsonLd: [data, breadcrumbs],
    siteName: name,
  }
}

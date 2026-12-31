import { describe, expect, it } from 'vitest'
import { imageSrcSet, paragraphs, parsePrice, SLUG_PATTERN, slugify, telHref, zaloHref } from './catalog'
import { isPublicPath, safeRedirectTarget } from '../routing/public-paths'

describe('catalog helpers', () => {
  it('suggests ASCII slugs from Vietnamese product names', () => {
    expect(slugify('Máy pha Espresso La Marzocco Linea Mini')).toBe('may-pha-espresso-la-marzocco-linea-mini')
    expect(slugify('Bộ lọc nước Đức  BWT — 2 cấp')).toBe('bo-loc-nuoc-duc-bwt-2-cap')
    expect(slugify('  --  ')).toBe('')
    expect(slugify('-- Máy --')).toBe('may')
    // Cut at 120 characters without a dangling hyphen.
    expect(slugify(`${'a'.repeat(119)} b`)).toBe('a'.repeat(119))
    expect(slugify(`${'-'.repeat(50_000)}x`)).toBe('x')
    expect(SLUG_PATTERN.test(slugify('Máy xay Mahlkönig E65S GbW'))).toBe(true)
  })

  it('parses whole-VND prices and rejects anything else', () => {
    expect(parsePrice('')).toBeUndefined()
    expect(parsePrice('12.500.000')).toBe(12_500_000n)
    expect(parsePrice('12,500,000')).toBe(12_500_000n)
    expect(parsePrice('0')).toBe(0n)
    expect(parsePrice('1000000000000')).toBe(1_000_000_000_000n)
    expect(parsePrice('1000000000001')).toBeNull()
    expect(parsePrice('-5')).toBeNull()
    expect(parsePrice('12.5k')).toBeNull()
  })

  it('splits descriptions at blank lines', () => {
    expect(paragraphs('First line\nsame paragraph\n\n  Second  \n\n\n')).toEqual(['First line\nsame paragraph', 'Second'])
  })
})

describe('public paths', () => {
  it('treats the website as public and keeps staff pages private', () => {
    for (const path of ['/', '/products', '/products/may-xay', '/contact', '/login']) expect(isPublicPath(path)).toBe(true)
    for (const path of ['/dashboard', '/admin/products', '/productsx', '/profile']) expect(isPublicPath(path)).toBe(false)
  })

  it('sends staff to the dashboard instead of back to public pages', () => {
    expect(safeRedirectTarget(undefined)).toBe('/dashboard')
    expect(safeRedirectTarget('/products/x')).toBe('/dashboard')
    expect(safeRedirectTarget('//evil.example')).toBe('/dashboard')
    expect(safeRedirectTarget('/admin/products?q=x')).toBe('/admin/products?q=x')
    // D16: what the URL parser would turn into another origin or a public page.
    for (const crafted of [
      '/\t/evil.example',
      '/\n/evil.example',
      '/\r\n/evil.example',
      '/\\evil.example',
      '/admin/../products',
      '/\u0000x',
    ]) {
      expect(safeRedirectTarget(crafted), JSON.stringify(crafted)).toBe('/dashboard')
    }
    expect(safeRedirectTarget('/admin/users#roles')).toBe('/admin/users#roles')
  })
})

describe('contact links', () => {
  it('dial and open Zalo with digits only', () => {
    expect(telHref('+84 (28) 1234-5678')).toBe('tel:+842812345678')
    expect(zaloHref('0901 234 567')).toBe('https://zalo.me/0901234567')
  })
})

describe('imageSrcSet', () => {
  const urls = { thumbnailUrl: '/media/catalog/a/thumbnail', displayUrl: '/media/catalog/a/display', webp: [] }
  it('offers both renditions at their stored widths', () => {
    expect(imageSrcSet({ ...urls, width: 1600, height: 1200 })).toBe('/media/catalog/a/thumbnail 480w, /media/catalog/a/display 1600w')
    expect(imageSrcSet({ ...urls, width: 900, height: 1600 })).toBe('/media/catalog/a/thumbnail 270w, /media/catalog/a/display 900w')
  })
  it('offers only the WebP renditions once the photo has them', () => {
    const webp = [
      { url: '/media/catalog/a/webp-480', width: 480 },
      { url: '/media/catalog/a/webp-800', width: 800 },
    ]
    expect(imageSrcSet({ ...urls, webp, width: 1600, height: 1200 })).toBe('/media/catalog/a/webp-480 480w, /media/catalog/a/webp-800 800w')
  })
  it('uses one rendition when the photo is no larger than a thumbnail', () => {
    expect(imageSrcSet({ ...urls, width: 400, height: 300 })).toBe('/media/catalog/a/display 400w')
  })
})

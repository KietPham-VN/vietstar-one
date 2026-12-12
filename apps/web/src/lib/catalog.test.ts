import { describe, expect, it } from 'vitest'
import { paragraphs, parsePrice, SLUG_PATTERN, slugify } from './catalog'
import { isPublicPath, safeRedirectTarget } from './public-paths'

describe('catalog helpers', () => {
  it('suggests ASCII slugs from Vietnamese product names', () => {
    expect(slugify('Máy pha Espresso La Marzocco Linea Mini')).toBe('may-pha-espresso-la-marzocco-linea-mini')
    expect(slugify('Bộ lọc nước Đức  BWT — 2 cấp')).toBe('bo-loc-nuoc-duc-bwt-2-cap')
    expect(slugify('  --  ')).toBe('')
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
  })
})

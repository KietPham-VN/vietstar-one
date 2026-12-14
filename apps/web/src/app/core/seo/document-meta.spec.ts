import { TestBed } from '@angular/core/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { DocumentMeta, PUBLIC_ORIGIN, scriptJson } from './document-meta'

// Ported from 213da57:apps/web/src/lib/document-meta.test.ts, plus the JSON-LD
// serialization the legacy server renderer used.

function meta(): DocumentMeta {
  TestBed.configureTestingModule({ providers: [{ provide: PUBLIC_ORIGIN, useValue: 'https://vietstar.example' }] })
  return TestBed.inject(DocumentMeta)
}

afterEach(() => {
  for (const element of Array.from(document.head.querySelectorAll('[data-seo]'))) element.remove()
  document.title = ''
})

describe('DocumentMeta', () => {
  it('sets the title, description, canonical address and preview tags', () => {
    meta().apply({
      title: 'Máy xay | Vietstar',
      description: 'Mô tả',
      canonicalPath: '/products/may-xay',
      siteName: 'Vietstar',
      image: { url: '/media/catalog/a/display', alt: 'Máy xay', width: 1600, height: 1200 },
    })
    expect(document.title).toBe('Máy xay | Vietstar')
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Mô tả')
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://vietstar.example/products/may-xay')
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe(
      'https://vietstar.example/media/catalog/a/display',
    )
    expect(document.head.querySelector('meta[property="og:image:secure_url"]')?.getAttribute('content')).toBe(
      'https://vietstar.example/media/catalog/a/display',
    )
    expect(document.head.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary_large_image')
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
  })

  it('marks pages without a canonical address as not indexable', () => {
    const service = meta()
    service.apply({ title: 'Tìm kiếm', description: '', canonicalPath: '/products', siteName: 'Vietstar' })
    service.apply({ title: 'Tìm kiếm', description: '', canonicalPath: null, siteName: 'Vietstar' })
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull()
    expect(document.head.querySelector('meta[property="og:url"]')).toBeNull()
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, follow')
    expect(document.head.querySelector('meta[name="twitter:card"]')?.getAttribute('content')).toBe('summary')
  })

  it('writes JSON-LD with sorted keys and markup characters escaped', () => {
    expect(scriptJson({ name: '</script><b>&', '@type': 'Product', brand: { name: 'A', '@type': 'Brand' } })).toBe(
      '{"@type":"Product","brand":{"@type":"Brand","name":"A"},"name":"\\u003c/script\\u003e\\u003cb\\u003e\\u0026"}',
    )
  })
})

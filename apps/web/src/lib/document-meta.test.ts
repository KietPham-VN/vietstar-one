import { afterEach, describe, expect, it } from 'vite-plus/test'
import { applyDocumentMeta } from './document-meta'

afterEach(() => {
  document.head.innerHTML = ''
  document.title = ''
})

describe('applyDocumentMeta', () => {
  it('sets the title, description, canonical address and preview tags', () => {
    applyDocumentMeta(
      { title: 'Máy xay | Vietstar', description: 'Mô tả', canonicalPath: '/products/may-xay', image: '/media/catalog/a/display' },
      'https://vietstar.example',
    )
    expect(document.title).toBe('Máy xay | Vietstar')
    expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Mô tả')
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe('https://vietstar.example/products/may-xay')
    expect(document.head.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe(
      'https://vietstar.example/media/catalog/a/display',
    )
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull()
  })

  it('marks pages without a canonical address as not indexable', () => {
    applyDocumentMeta({ title: 'Tìm kiếm', description: '', canonicalPath: '/products' }, 'https://vietstar.example')
    applyDocumentMeta({ title: 'Tìm kiếm', description: '', canonicalPath: null }, 'https://vietstar.example')
    expect(document.head.querySelector('link[rel="canonical"]')).toBeNull()
    expect(document.head.querySelector('meta[property="og:url"]')).toBeNull()
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, follow')
  })
})

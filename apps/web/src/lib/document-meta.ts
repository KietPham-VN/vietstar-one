import { useEffect } from 'react'

/**
 * Title and link-preview tags of a website page after client-side
 * navigation. The server renders the same tags into the first document (see
 * apps/server/src/website), which is what crawlers and link previews read;
 * this keeps the open tab consistent as visitors move between pages.
 */
export interface DocumentMeta {
  title: string
  description: string
  /** Path of the canonical address; `null` marks a page that must not be indexed. */
  canonicalPath: string | null
  /** Absolute or root-relative address of the preview image. */
  image?: string
}

/** The address the document was loaded for: its server-rendered data describes this page only. */
const LOADED_AT = typeof window === 'undefined' ? '' : window.location.pathname

function upsert(selector: string, create: () => HTMLElement, attribute: string, value: string | null) {
  let element = document.head.querySelector<HTMLElement>(selector)
  if (value === null) {
    element?.remove()
    return
  }
  if (!element) {
    element = create()
    element.setAttribute('data-seo', '')
    document.head.append(element)
  }
  element.setAttribute(attribute, value)
}

function meta(key: 'name' | 'property', name: string, content: string | null) {
  upsert(
    `meta[${key}="${name}"]`,
    () => {
      const element = document.createElement('meta')
      element.setAttribute(key, name)
      return element
    },
    'content',
    content,
  )
}

export function applyDocumentMeta(page: DocumentMeta, origin = window.location.origin) {
  document.title = page.title
  const canonical = page.canonicalPath === null ? null : new URL(page.canonicalPath, origin).href
  const image = page.image ? new URL(page.image, origin).href : null
  meta('name', 'description', page.description)
  meta('name', 'robots', canonical === null ? 'noindex, follow' : null)
  upsert(
    'link[rel="canonical"]',
    () => {
      const element = document.createElement('link')
      element.setAttribute('rel', 'canonical')
      return element
    },
    'href',
    canonical,
  )
  meta('property', 'og:title', page.title)
  meta('property', 'og:description', page.description)
  meta('property', 'og:url', canonical)
  meta('property', 'og:image', image)
  if (window.location.pathname !== LOADED_AT) {
    // Structured data and image details rendered for the first page would
    // describe the wrong page now.
    for (const stale of document.head.querySelectorAll(
      'script[type="application/ld+json"][data-seo], meta[property^="og:image:"][data-seo]',
    )) {
      stale.remove()
    }
  }
}

/** Applies `page` while mounted (and whenever it changes); `null` leaves the document alone. */
export function useDocumentMeta(page: DocumentMeta | null) {
  const key = page ? JSON.stringify(page) : null
  useEffect(() => {
    if (!key) return
    const previous = document.title
    applyDocumentMeta(JSON.parse(key) as DocumentMeta)
    return () => {
      document.title = previous
    }
  }, [key])
}

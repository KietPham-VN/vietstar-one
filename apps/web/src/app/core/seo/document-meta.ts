import { DOCUMENT, inject, Injectable, InjectionToken, signal } from '@angular/core'
import { compareCodeUnits } from '../format/text'

/**
 * Title, link-preview tags and structured data of a website page, the same
 * set the legacy server renderer wrote (213da57:apps/server/src/website/render): the
 * server-side render emits them for crawlers and link previews, and client
 * navigation keeps the open tab consistent.
 */
export interface PageMeta {
  title: string
  description: string
  /** Path of the canonical address; `null` marks a page that must not be indexed. */
  canonicalPath: string | null
  /** The page's photograph (root-relative or absolute), with its dimensions. */
  image?: { url: string; alt: string; width: number; height: number }
  /** JSON-LD documents (Organization, Product, BreadcrumbList). */
  jsonLd?: readonly object[]
  /** `og:site_name`: the company name staff entered, or the default brand. */
  siteName: string
}

/** The website's public origin without a trailing slash, for canonical and preview addresses. */
export const PUBLIC_ORIGIN = new InjectionToken<string>('PUBLIC_ORIGIN', {
  providedIn: 'root',
  factory: () => inject(DOCUMENT).location.origin,
})

/** Marks every tag this service owns, so the next page replaces them. */
const SEO_ATTRIBUTE = 'data-seo'

/** JSON with sorted keys (as serde_json wrote it) that is safe inside a `<script>` element. */
export function scriptJson(value: unknown): string {
  const sorted = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(sorted)
    if (input && typeof input === 'object') {
      return Object.fromEntries(
        Object.entries(input)
          .sort(([a], [b]) => compareCodeUnits(a, b))
          .map(([key, nested]) => [key, sorted(nested)]),
      )
    }
    return input
  }
  return JSON.stringify(sorted(value)).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')
}

/** The ordered head tags of a page, as attribute maps; `script` entries carry JSON-LD text. */
export type HeadTag = { tag: 'meta' | 'link'; attributes: Record<string, string> } | { tag: 'script'; text: string }

export function headTags(page: PageMeta, origin: string): HeadTag[] {
  const tags: HeadTag[] = []
  const meta = (key: 'name' | 'property', name: string, content: string) => tags.push({ tag: 'meta', attributes: { [key]: name, content } })
  meta('name', 'description', page.description)
  if (page.canonicalPath === null) {
    meta('name', 'robots', 'noindex, follow')
  } else {
    const url = new URL(page.canonicalPath, `${origin}/`).href
    tags.push({ tag: 'link', attributes: { rel: 'canonical', href: url } })
    meta('property', 'og:url', url)
  }
  meta('property', 'og:type', 'website')
  meta('property', 'og:site_name', page.siteName)
  meta('property', 'og:locale', 'vi_VN')
  meta('property', 'og:title', page.title)
  meta('property', 'og:description', page.description)
  if (page.image) {
    const url = new URL(page.image.url, `${origin}/`).href
    meta('property', 'og:image', url)
    if (url.startsWith('https://')) meta('property', 'og:image:secure_url', url)
    meta('property', 'og:image:type', 'image/jpeg')
    meta('property', 'og:image:width', String(page.image.width))
    meta('property', 'og:image:height', String(page.image.height))
    if (page.image.alt) meta('property', 'og:image:alt', page.image.alt)
    meta('name', 'twitter:card', 'summary_large_image')
  } else {
    meta('name', 'twitter:card', 'summary')
  }
  for (const data of page.jsonLd ?? []) tags.push({ tag: 'script', text: scriptJson(data) })
  return tags
}

/**
 * Writes page metadata into the document head, during server rendering and
 * after client navigation alike. Staff pages carry `noindex` only.
 */
@Injectable({ providedIn: 'root' })
export class DocumentMeta {
  private readonly document = inject(DOCUMENT)
  private readonly origin = inject(PUBLIC_ORIGIN)
  private readonly written = signal({ text: '' })
  /** The title last written. Each write is a new object: two pages may share a title. */
  readonly title = this.written.asReadonly()

  apply(page: PageMeta): void {
    this.write(page.title)
    this.replace(headTags(page, this.origin))
  }

  /** A page that must not be indexed and has no preview (sign-in, staff, not found). */
  noindex(title: string): void {
    this.write(title)
    this.replace([{ tag: 'meta', attributes: { name: 'robots', content: 'noindex' } }])
  }

  private write(title: string): void {
    this.document.title = title
    this.written.set({ text: title })
  }

  private replace(tags: HeadTag[]): void {
    const head = this.document.head
    for (const stale of Array.from(head.querySelectorAll(`[${SEO_ATTRIBUTE}]`))) stale.remove()
    for (const entry of tags) {
      const element = this.document.createElement(entry.tag)
      if (entry.tag === 'script') {
        element.setAttribute('type', 'application/ld+json')
        element.textContent = entry.text
      } else {
        for (const [name, value] of Object.entries(entry.attributes)) element.setAttribute(name, value)
      }
      element.setAttribute(SEO_ATTRIBUTE, '')
      head.appendChild(element)
    }
  }
}

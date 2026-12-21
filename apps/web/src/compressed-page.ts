import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { constants, gzip } from 'node:zlib'
import type { RenderedPage } from './page-cache'
import { accepts } from './precompressed'

const gzipAsync = promisify(gzip)
// As at the edge: below this a compressed copy saves less than its headers cost.
const MINIMUM_BYTES = 1024

/**
 * Adds a gzip copy and a validator to a rendered HTML page, made once and kept with the page in the cache, and marks
 * the page as varying by `Accept-Encoding`. The edge proxy would otherwise compress the same cached page again for every
 * request, which on its small CPU budget halves the pages it can serve. Other responses are returned as they are.
 */
export async function withGzip(page: RenderedPage): Promise<RenderedPage> {
  const type = page.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
  if (!type.startsWith('text/html')) return page
  // A validator for a page that was found: a repeat view then costs headers, not the document (server.ts).
  const etag = page.status === 200 ? createHash('sha256').update(page.body).digest('base64url').slice(0, 22) : undefined
  if (page.body.byteLength < MINIMUM_BYTES) return { ...page, etag }
  const compressed = await gzipAsync(page.body, { level: constants.Z_DEFAULT_COMPRESSION })
  const copy = new Uint8Array(new ArrayBuffer(compressed.byteLength))
  copy.set(compressed)
  const headers: RenderedPage['headers'] = [...page.headers.filter(([name]) => name.toLowerCase() !== 'vary'), ['Vary', 'Accept-Encoding']]
  return { ...page, headers, gzip: copy, etag }
}

/** What goes to one client: the headers, the body, and the body's validator when the page has one. */
export interface SentPage {
  readonly headers: RenderedPage['headers']
  readonly body: Uint8Array<ArrayBuffer>
  readonly etag?: string
}

/**
 * What to send to a client with this `Accept-Encoding`: the gzip copy when there is one and the client accepts it.
 * The two forms are different bytes, so each has its own strong `ETag`.
 */
export function forClient(page: RenderedPage, acceptEncoding: string | undefined): SentPage {
  const gzip = accepts(acceptEncoding, 'gzip') ? page.gzip : undefined
  const suffix = gzip ? '.gz' : ''
  const etag = page.etag === undefined ? undefined : `"${page.etag}${suffix}"`
  return {
    headers: [...page.headers, ...(gzip ? [['Content-Encoding', 'gzip'] as const] : []), ...(etag ? [['ETag', etag] as const] : [])],
    body: gzip ?? page.body,
    etag,
  }
}

/** Whether `If-None-Match` names this validator (the weak comparison of RFC 9110: a `W/` prefix is ignored). */
export function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  const field = (ifNoneMatch ?? '').trim()
  if (field === '*') return true
  // Whole quoted tags: a comma or a star inside the quotes belongs to the tag.
  return (field.match(/(?:W\/)?"[^"]*"/g) ?? []).some((given) => given.replace(/^W\//, '') === etag)
}

/** Headers of the full response that a `304` repeats: everything but those that describe a body. */
export function withoutBodyHeaders(headers: RenderedPage['headers']): RenderedPage['headers'] {
  return headers.filter(([name]) => !['content-type', 'content-length', 'content-encoding'].includes(name.toLowerCase()))
}

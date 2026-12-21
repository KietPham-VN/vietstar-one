import { promisify } from 'node:util'
import { constants, gzip } from 'node:zlib'
import type { RenderedPage } from './page-cache'
import { accepts } from './precompressed'

const gzipAsync = promisify(gzip)
// As at the edge: below this a compressed copy saves less than its headers cost.
const MINIMUM_BYTES = 1024

/**
 * Adds a gzip copy to a rendered HTML page, made once and kept with the page in the cache, and marks the page as
 * varying by `Accept-Encoding`. The edge proxy would otherwise compress the same cached page again for every
 * request, which on its small CPU budget halves the pages it can serve. Other responses are returned as they are.
 */
export async function withGzip(page: RenderedPage): Promise<RenderedPage> {
  const type = page.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? ''
  if (!type.startsWith('text/html') || page.body.byteLength < MINIMUM_BYTES) return page
  const compressed = await gzipAsync(page.body, { level: constants.Z_DEFAULT_COMPRESSION })
  const copy = new Uint8Array(new ArrayBuffer(compressed.byteLength))
  copy.set(compressed)
  return { ...page, headers: [...page.headers.filter(([name]) => name.toLowerCase() !== 'vary'), ['Vary', 'Accept-Encoding']], gzip: copy }
}

/** What to send to a client with this `Accept-Encoding`: the gzip copy when there is one and the client accepts it. */
export function forClient(page: RenderedPage, acceptEncoding: string | undefined): Pick<RenderedPage, 'headers' | 'body'> {
  if (!page.gzip || !accepts(acceptEncoding, 'gzip')) return { headers: page.headers, body: page.body }
  return { headers: [...page.headers, ['Content-Encoding', 'gzip']], body: page.gzip }
}

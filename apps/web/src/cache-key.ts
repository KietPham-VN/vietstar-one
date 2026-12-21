/**
 * The query parameters each server-rendered route reads (app.routes.server.ts, and the inputs the routed pages bind
 * from the address). Everything else in a query string (campaign tags, click identifiers) changes nothing in the
 * rendered page. cache-key.spec.ts fails when a page binds a parameter that is not listed here.
 */
export const PAGE_PARAMETERS: Readonly<Record<string, readonly string[]>> = {
  '': [],
  products: ['category', 'condition', 'q'],
  'products/:slug': [],
  contact: [],
}

function route(path: string): string | undefined {
  if (path === '/') return ''
  if (path === '/products') return 'products'
  if (path === '/contact') return 'contact'
  return /^\/products\/[^/]+$/.test(path) ? 'products/:slug' : undefined
}

/**
 * Paths the classifier above cannot be sure of: an encoded or matrix form (`/%70roducts`, `/products;x=1`) reaches the
 * same page in Angular's router as the plain one, and the page then reads the query.
 */
const UNUSUAL = /[%;]/

/**
 * The page cache's key for an address: the host, the path and only the parameters the page reads, in a fixed order.
 * `/?utm_source=a` and `/` are one page; `/products?q=a` and `/products?q=b` are two. Any other path is rendered in
 * the browser, where the server sends the same shell whatever the query says, so its key is the path alone; a path
 * in an unusual form keeps its whole query, since it may be a server-rendered page under another spelling.
 */
export function cacheKey(host: string, url: string): string {
  const cut = url.indexOf('?')
  const path = cut < 0 ? url : url.slice(0, cut)
  if (cut >= 0 && UNUSUAL.test(path)) return `${host} ${url}`
  const reads = PAGE_PARAMETERS[route(path) ?? '*'] ?? []
  if (cut < 0 || reads.length === 0) return `${host} ${path}`
  const given = new URLSearchParams(url.slice(cut + 1))
  const kept = reads.flatMap((name) => given.getAll(name).map((value) => `${name}=${encodeURIComponent(value)}`))
  return kept.length > 0 ? `${host} ${path}?${kept.join('&')}` : `${host} ${path}`
}

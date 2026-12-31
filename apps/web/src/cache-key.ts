/**
 * The query parameters each server-rendered route reads (app.routes.server.ts, and the inputs the routed pages bind
 * from the address). Everything else in a query string (campaign tags, click identifiers) changes nothing in the
 * rendered page. cache-key.spec.ts fails when a page binds a parameter that is not listed here.
 */
export const PAGE_PARAMETERS: Readonly<Record<string, readonly string[]>> = {
  '': [],
  products: ['category', 'condition', 'q'],
  'products/:slug': [],
  // What the form's note starts with: a page that names one visitor's product must not reach another visitor.
  contact: ['product', 'q', 'topic'],
  privacy: [],
}

function route(path: string): string | undefined {
  if (path === '/') return ''
  if (path === '/products') return 'products'
  if (path === '/contact') return 'contact'
  if (path === '/privacy') return 'privacy'
  return /^\/products\/[^/]+$/.test(path) ? 'products/:slug' : undefined
}

/**
 * Paths the classifier above cannot be sure of: an encoded or matrix form (`/%70roducts`, `/products;x=1`), a
 * repeated slash (`//products`) and an outlet group (`/(products)`) reach the same page in Angular's router as the
 * plain one, and the page then reads the query.
 */
const UNUSUAL = /[%;()]|\/\//

/**
 * One `name` or `name=value` piece of a query, as Angular's router and `URLSearchParams` both read it. The router
 * stops reading a query at a second `?`, at a piece that starts with `=` and at a `#`, where `URLSearchParams` goes
 * on; a query with such a piece is not one the two agree on.
 */
const PLAIN_PIECE = /^[^=?#]+(?:=[^#]*)?$/

/** True when the router and `URLSearchParams` read the same parameters from the query. */
function plain(query: string): boolean {
  if (!query.split('&').every((piece) => piece === '' || PLAIN_PIECE.test(piece))) return false
  try {
    // The router decodes with decodeURIComponent, which refuses a broken escape that URLSearchParams accepts.
    decodeURIComponent(query)
    return true
  } catch {
    return false
  }
}

/**
 * The page cache's key for an address: the host, the path and only the parameters the page reads, in a fixed order.
 * `/?utm_source=a` and `/` are one page; `/products?q=a` and `/products?q=b` are two. Any other path is rendered in
 * the browser, where the server sends the same shell whatever the query says, so its key is the path alone. An
 * address the key cannot be sure of keeps its whole text and is a page of its own: a path in an unusual form (it may
 * be a server-rendered page under another spelling) and a query the router would read differently from this
 * function, which would otherwise store one page under another page's key.
 */
export function cacheKey(host: string, url: string): string {
  const cut = url.indexOf('?')
  const path = cut < 0 ? url : url.slice(0, cut)
  if (cut < 0) return `${host} ${path}`
  const query = url.slice(cut + 1)
  if (UNUSUAL.test(path) || url.includes('#') || !plain(query)) return `${host} ${url}`
  const reads = PAGE_PARAMETERS[route(path) ?? '*'] ?? []
  if (reads.length === 0) return `${host} ${path}`
  const given = new URLSearchParams(query)
  const kept = reads.flatMap((name) => given.getAll(name).map((value) => `${name}=${encodeURIComponent(value)}`))
  return kept.length > 0 ? `${host} ${path}?${kept.join('&')}` : `${host} ${path}`
}

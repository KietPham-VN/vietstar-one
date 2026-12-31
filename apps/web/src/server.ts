import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node'
import express from 'express'
import { join } from 'node:path'
import { analyticsId, analyticsTag } from './analytics-tag'
import { apiInternalUrl } from './app/core/api/server-transport'
import { isWebsitePath } from './app/core/routing/public-paths'
import { cacheKey } from './cache-key'
import { canonicalAddress } from './canonical-address'
import { forClient, matches, withGzip, withoutBodyHeaders } from './compressed-page'
import { contentSecurityPolicy } from './csp'
import { PageCache, type RenderedPage } from './page-cache'
import { precompressed } from './precompressed'
import { telemetryTag, withTelemetryTag } from './telemetry-tag'

/**
 * Hosts the renderer answers for (Angular refuses others, against
 * server-side request forgery): the public website's host, local addresses,
 * and any listed in VIETSTAR_ALLOWED_HOSTS (comma-separated). NG_ALLOWED_HOSTS
 * is honoured by Angular as well.
 */
function allowedHosts(): string[] {
  const hosts = new Set(['localhost', '127.0.0.1'])
  const publicUrl = process.env['VIETSTAR_PUBLIC_URL']
  if (publicUrl) {
    try {
      hosts.add(new URL(publicUrl).hostname)
    } catch {
      // An invalid public address is reported by the renderer's origin fallback.
    }
  }
  for (const host of (process.env['VIETSTAR_ALLOWED_HOSTS'] ?? '').split(',')) {
    if (host.trim()) hosts.add(host.trim())
  }
  return [...hosts]
}

const browserDistFolder = join(import.meta.dirname, '../browser')
const app = express()
app.disable('x-powered-by')
const angularApp = new AngularNodeAppEngine({ allowedHosts: allowedHosts() })

// Container healthcheck (internal: Caddy answers /healthz at the edge). Never calls the backend.
app.get('/healthz', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.type('text/plain').send('ok')
})

app.use(canonicalAddress)

// Build output; robots, sitemaps, /media and /api are served by the backend behind Caddy. Content-hashed files
// (`chunk-BT_7bJSX.js`) never change and are cached for a year; the rest (favicon) for an hour.
// Scripts and styles go out as the Brotli or gzip copy the build wrote beside them (precompressed.ts), under the
// same caching rule as the file they stand for.
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+(?:\.br|\.gz)?$/
app.use(precompressed(browserDistFolder))
app.use(
  express.static(browserDistFolder, {
    index: false,
    redirect: false,
    setHeaders: (res, file) => {
      res.setHeader('Cache-Control', HASHED.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600')
    },
  }),
)
// A build file that does not exist (a chunk of an older release) is a plain 404, not a rendered page.
app.use((req, res, next) => {
  if (!/\.[A-Za-z0-9]+$/.test(req.path)) {
    next()
    return
  }
  res.setHeader('Cache-Control', 'no-cache')
  res.status(404).type('text/plain').send('Not found')
})
// Pages are rendered once per address and catalog revision (page-cache.ts): a render costs about 20 ms of CPU, the
// revision read about 1 ms. Only GET and HEAD are cached; the rendered page never depends on cookies or other request headers
// (server rendering calls the API anonymously), only on the address and the host.
const pageCache = new PageCache({ revision: readRevision })
const NULL_BODY = new Set([101, 103, 204, 205, 304])

async function readRevision(): Promise<string | undefined> {
  const response = await fetch(`${apiInternalUrl()}/internal/catalog-revision`, { signal: AbortSignal.timeout(2_000) })
  return response.ok ? await response.text() : undefined
}

const telemetry = telemetryTag(process.env)
const analytics = analyticsTag(analyticsId(process.env))

async function render(req: express.Request): Promise<RenderedPage | undefined> {
  const response = await angularApp.handle(req)
  if (!response) return undefined
  const headers = new Headers(response.headers)
  // Rendered pages carry live catalog data: never cache them in shared caches.
  headers.set('Cache-Control', 'no-cache')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('X-Content-Type-Options', 'nosniff')
  // same-origin, not no-referrer: nothing leaves for other sites, and same-origin form posts (sign-out) keep the
  // Origin header the API checks; with no-referrer browsers send `Origin: null` and the post is refused.
  headers.set('Referrer-Policy', 'same-origin')
  let body = new Uint8Array(await response.arrayBuffer())
  // The policy names this document's own inline scripts, so the page is read whole before it is sent.
  if (headers.get('content-type')?.startsWith('text/html')) {
    // A page opened outside the website (sign-in, staff) never learns of analytics, and its policy stays strict.
    const measured = analytics !== '' && isWebsitePath(req.path)
    const tags = telemetry + (measured ? analytics : '')
    const html = withTelemetryTag(new TextDecoder().decode(body), tags)
    if (tags !== '') body = new TextEncoder().encode(html)
    headers.set('Content-Security-Policy', contentSecurityPolicy(html, measured))
  }
  return withGzip({ status: response.status, headers: [...headers], body })
}

app.use((req, res, next) => {
  const arrivedAt = performance.now()
  // HEAD is answered from the GET entry. The key holds only what the page reads from the address (cache-key.ts).
  const cached = req.method === 'GET' || req.method === 'HEAD'
  const page = cached ? pageCache.page(cacheKey(req.headers.host ?? '', req.originalUrl), arrivedAt, () => render(req)) : render(req)
  page
    .then((rendered) => {
      if (!rendered) {
        next()
        return
      }
      // The page's gzip copy for a client that accepts it: the edge then passes it on instead of compressing it.
      const sent = forClient(rendered, req.headers['accept-encoding']?.toString())
      // The revision was read after this request arrived, so a matching validator names the current page.
      const unchanged = cached && sent.etag !== undefined && matches(req.headers['if-none-match'], sent.etag)
      const status = unchanged ? 304 : rendered.status
      const body = NULL_BODY.has(status) || req.method === 'HEAD' ? null : sent.body
      const headers = unchanged ? withoutBodyHeaders(sent.headers) : sent.headers
      return writeResponseToNodeResponse(new Response(body, { status, headers: headers as [string, string][] }), res)
    })
    .catch(next)
})

if (isMainModule(import.meta.url)) {
  const port = process.env['PORT'] || 4000
  const server = app.listen(port, () => {
    console.log(`Vietstar web renderer listening on http://localhost:${port}`)
  })
  // Node as PID 1 ignores SIGTERM unless the process handles it: without this Docker waits out the stop timeout
  // and kills the renderer mid-request. Stop accepting connections, let open requests finish, then exit.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => {
      server.close(() => process.exit(0))
      server.closeIdleConnections()
      setTimeout(() => process.exit(0), 10_000).unref()
    })
  }
}

export const reqHandler = createNodeRequestHandler(app)

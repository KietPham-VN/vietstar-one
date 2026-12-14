import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node'
import express from 'express'
import { join } from 'node:path'
import { contentSecurityPolicy } from './csp'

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

// One address per page, as the Rust server had: `/products/abc/?ref=x` moves to `/products/abc?ref=x`. Leading
// slashes and backslashes collapse to one, so a path such as `//evil.example/` never becomes an off-site redirect.
app.use((req, res, next) => {
  if (req.path.length <= 1 || !req.path.endsWith('/')) {
    next()
    return
  }
  const path = (req.path.replace(/\/+$/, '') || '/').replace(/^[/\\]+/, '/')
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''
  res.setHeader('Cache-Control', 'no-cache')
  res.redirect(301, path + query)
})

// Build output; robots, sitemaps, /media and /api are served by the backend behind Caddy. Content-hashed files
// (`chunk-BT_7bJSX.js`) never change and are cached for a year; the rest (favicon) for an hour.
const HASHED = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/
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
app.use((req, res, next) => {
  angularApp
    .handle(req)
    .then((response) => {
      if (!response) {
        next()
        return
      }
      // Rendered pages carry live catalog data: never cache them in shared caches.
      res.setHeader('Cache-Control', 'no-cache')
      res.setHeader('X-Frame-Options', 'DENY')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      // same-origin, not no-referrer: nothing leaves for other sites, and same-origin form posts (sign-out) keep the
      // Origin header the API checks; with no-referrer browsers send `Origin: null` and the post is refused.
      res.setHeader('Referrer-Policy', 'same-origin')
      if (!response.headers.get('content-type')?.startsWith('text/html')) return writeResponseToNodeResponse(response, res)
      // The policy names this document's own inline scripts, so the page is read whole before it is sent.
      return response.text().then((html) => {
        const headers = new Headers(response.headers)
        headers.set('Content-Security-Policy', contentSecurityPolicy(html))
        return writeResponseToNodeResponse(new Response(html, { status: response.status, statusText: response.statusText, headers }), res)
      })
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

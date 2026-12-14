import { AngularNodeAppEngine, createNodeRequestHandler, isMainModule, writeResponseToNodeResponse } from '@angular/ssr/node'
import express from 'express'
import { join } from 'node:path'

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

// Hashed build output; robots, sitemaps, /media and /api are served by the backend behind Caddy.
app.use(express.static(browserDistFolder, { maxAge: '1y', immutable: true, index: false, redirect: false }))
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
      res.setHeader('X-Content-Type-Options', 'nosniff')
      // same-origin, not no-referrer: nothing leaves for other sites, and same-origin form posts (sign-out) keep the
      // Origin header the API checks; with no-referrer browsers send `Origin: null` and the post is refused.
      res.setHeader('Referrer-Policy', 'same-origin')
      return writeResponseToNodeResponse(response, res)
    })
    .catch(next)
})

if (isMainModule(import.meta.url)) {
  const port = process.env['PORT'] || 4000
  app.listen(port, () => {
    console.log(`Vietstar web renderer listening on http://localhost:${port}`)
  })
}

export const reqHandler = createNodeRequestHandler(app)

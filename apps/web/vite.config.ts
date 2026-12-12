import { readFile } from 'node:fs/promises'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'

const grpcTarget = process.env.VIETSTAR_GRPC_PROXY_TARGET ?? 'http://127.0.0.1:50051'
const httpTarget = process.env.VIETSTAR_HTTP_PROXY_TARGET ?? 'http://127.0.0.1:8000'

/** Website pages rendered with server metadata; mirrors the routes in apps/server/src/website. */
const WEBSITE_DOCUMENT = /^\/(?:products(?:\/[^/]+)?|contact)?\/?$/

/**
 * Development counterpart of the server's website documents: places the
 * metadata and crawlable content from `/api/site/page` into Vite's
 * `index.html`, with the page's HTTP status. Without the API the plain
 * document is served, as before.
 */
function websiteDocuments(): Plugin {
  return {
    name: 'vietstar-website-documents',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.originalUrl ?? req.url ?? '/', 'http://localhost')
        if (req.method !== 'GET' || !req.headers.accept?.includes('text/html') || !WEBSITE_DOCUMENT.test(url.pathname)) {
          next()
          return
        }
        try {
          const query = new URLSearchParams(url.search)
          query.set('path', url.pathname)
          const response = await fetch(`${httpTarget}/api/site/page?${query}`, { signal: AbortSignal.timeout(3000) })
          if (!response.ok) {
            next()
            return
          }
          const page = (await response.json()) as { status: number; head: string; body: string }
          const template = await readFile(new URL('./index.html', import.meta.url), 'utf8')
          const html = (await server.transformIndexHtml(url.pathname + url.search, template))
            .replace(/<title>[^<]*<\/title>\s*/, '')
            // Function replacements: page text must never be read as a $-pattern.
            .replace('</head>', () => `${page.head}</head>`)
            .replace('<div id="root"></div>', () => `<div id="root">${page.body}</div>`)
          res.statusCode = page.status
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.setHeader('Cache-Control', 'no-cache')
          res.end(html)
        } catch {
          next()
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), websiteDocuments()],
  // Scan every module up front. Routes load lazily, so dependencies first
  // seen on navigation would otherwise make Vite re-optimize and reload the
  // page mid-session (seen as an intermittent E2E failure).
  optimizeDeps: {
    entries: ['index.html', 'src/**/*.{ts,tsx}', '!src/**/*.test.{ts,tsx}', '!src/test/**'],
  },
  server: {
    proxy: {
      '/vietstar.system.v1.SystemService': grpcTarget,
      // Every identity service (AuthService, UserService, RoleService, ...).
      '/vietstar.identity.v1.': grpcTarget,
      // Every catalog service (PublicCatalogService, ProductService, ...).
      '/vietstar.catalog.v1.': grpcTarget,
      '/api': httpTarget,
      // Product photographs, served by the HTTP listener.
      '/media': httpTarget,
      '/robots.txt': httpTarget,
      '/sitemap.xml': httpTarget,
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test/setup.ts'],
  },
})

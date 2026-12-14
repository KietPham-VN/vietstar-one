// Development proxy for `ng serve`, mirroring 213da57:apps/web/vite.config.ts: the
// browser talks to one origin; gRPC-Web services, the HTTP API, media and the
// crawler files are served by the backend.
const target = process.env.VIETSTAR_HTTP_PROXY_TARGET ?? 'http://127.0.0.1:8000'

export default [
  {
    // Every generated service: vietstar.system.v1.*, vietstar.identity.v1.*, vietstar.catalog.v1.*
    context: ['/vietstar.', '/api', '/media', '/robots.txt', '/sitemap.xml', '/sitemaps/'],
    target,
    changeOrigin: false,
    secure: false,
  },
]

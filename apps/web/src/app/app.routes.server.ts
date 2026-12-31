import { RenderMode, type ServerRoute } from '@angular/ssr'
import { STAFF_ROUTES } from './core/routing/staff-routes'

/** Staff and sign-in pages are never indexed and never rendered on the server. */
const NOINDEX = { 'X-Robots-Tag': 'noindex, nofollow' }

/**
 * The public website is rendered on the server for every request (no
 * prerendering: the catalog changes). The sign-in and staff pages render in
 * the browser, and so do `/admin` and `/operations`, which lead to the
 * dashboard; any other address is the client-rendered "not found" page with
 * status 404.
 */
export const serverRoutes: ServerRoute[] = [
  { path: '', renderMode: RenderMode.Server },
  { path: 'products', renderMode: RenderMode.Server },
  { path: 'products/:slug', renderMode: RenderMode.Server },
  { path: 'contact', renderMode: RenderMode.Server },
  { path: 'privacy', renderMode: RenderMode.Server },
  { path: 'login', renderMode: RenderMode.Client, headers: NOINDEX },
  ...['admin', 'operations', ...STAFF_ROUTES.map((route) => route.path)].map((path): ServerRoute => ({
    path,
    renderMode: RenderMode.Client,
    headers: NOINDEX,
  })),
  { path: '**', renderMode: RenderMode.Client, status: 404, headers: NOINDEX },
]

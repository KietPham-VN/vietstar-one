// Routes that render without a session. Session-expiry handling never
// redirects away from these, which prevents redirect loops on /login and
// keeps visitors of the public website out of the sign-in flow.
export const PUBLIC_PATHS = ['/login', '/forgot-password', '/reset-password', '/activate'] as const

/** The public website: home page, product catalog and contact page. */
export const WEBSITE_PATHS = ['/products', '/contact'] as const

/** Where staff land after signing in without a specific destination. */
export const STAFF_HOME = '/dashboard'

export function isWebsitePath(pathname: string): boolean {
  return pathname === '/' || WEBSITE_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

export function isPublicPath(pathname: string): boolean {
  return isWebsitePath(pathname) || PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

const REDIRECT_BASE = 'https://redirect.invalid'

/**
 * Accepts only same-origin relative paths for post-login redirects, so a
 * crafted ?redirect= cannot send the user to another site or back to a public
 * page. The target is resolved the way the browser will resolve it: URL
 * parsing drops tabs and newlines and reads backslashes as slashes, so
 * `/\t/evil.example` would otherwise become `//evil.example` (audit defect
 * D16). Control characters and backslashes are refused outright.
 */
export function safeRedirectTarget(target: string | undefined): string {
  // oxlint-disable-next-line no-control-regex -- control characters are what this refuses
  if (!target || !target.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(target)) return STAFF_HOME
  let url: URL
  try {
    url = new URL(target, REDIRECT_BASE)
  } catch {
    return STAFF_HOME
  }
  if (url.origin !== REDIRECT_BASE || isPublicPath(url.pathname)) return STAFF_HOME
  return `${url.pathname}${url.search}${url.hash}`
}

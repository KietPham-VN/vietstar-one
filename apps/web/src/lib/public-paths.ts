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

/**
 * Accepts only same-origin relative paths for post-login redirects, so a
 * crafted ?redirect= cannot send the user to another site or back to a public
 * page.
 */
export function safeRedirectTarget(target: string | undefined): string {
  if (!target || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) {
    return STAFF_HOME
  }
  const pathname = target.split(/[?#]/, 1)[0] ?? '/'
  return isPublicPath(pathname) ? STAFF_HOME : target
}

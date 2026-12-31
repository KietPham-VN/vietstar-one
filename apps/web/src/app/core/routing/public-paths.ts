// Routes that render without a session. Session-expiry handling never
// redirects away from these, which prevents redirect loops on /login and
// keeps visitors of the public website out of the sign-in flow. The password
// pages (forgot, reset, activate) moved to Keycloak and no longer exist here.
const PUBLIC_PATHS = ['/login'] as const

/** The public website: home page, product catalog, contact page and privacy notice. */
const WEBSITE_PATHS = ['/products', '/contact', '/privacy'] as const

/** Where staff land after signing in without a specific destination. */
export const STAFF_HOME = '/dashboard'

export function isWebsitePath(pathname: string): boolean {
  return pathname === '/' || WEBSITE_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

export function isPublicPath(pathname: string): boolean {
  return isWebsitePath(pathname) || PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

const REDIRECT_BASE = 'https://redirect.invalid'

/** Control characters (U+0000 to U+001F, U+007F) and backslashes. */
function hasUnsafeCharacter(target: string): boolean {
  for (const character of target) {
    const code = character.charCodeAt(0)
    if (code <= 0x1f || code === 0x7f || character === '\\') return true
  }
  return false
}

/**
 * Accepts only same-origin relative paths for post-login redirects, so a
 * crafted ?redirect= cannot send the user to another site or back to a public
 * page. The target is resolved the way the browser will resolve it: URL
 * parsing drops tabs and newlines and reads backslashes as slashes, so
 * `/\t/evil.example` would otherwise become `//evil.example` (audit defect
 * D16). Control characters and backslashes are refused outright.
 */
export function safeRedirectTarget(target: string | undefined): string {
  if (!target || !target.startsWith('/') || hasUnsafeCharacter(target)) return STAFF_HOME
  let url: URL
  try {
    url = new URL(target, REDIRECT_BASE)
  } catch {
    return STAFF_HOME
  }
  if (url.origin !== REDIRECT_BASE || isPublicPath(url.pathname)) return STAFF_HOME
  return `${url.pathname}${url.search}${url.hash}`
}

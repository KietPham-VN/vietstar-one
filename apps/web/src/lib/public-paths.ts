// Routes that render without a session. Session-expiry handling never
// redirects away from these, which prevents redirect loops on /login.
export const PUBLIC_PATHS = ['/login', '/forgot-password', '/reset-password', '/activate'] as const

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

/**
 * Accepts only same-origin relative paths for post-login redirects, so a
 * crafted ?redirect= cannot send the user to another site or back to a public
 * page.
 */
export function safeRedirectTarget(target: string | undefined): string {
  if (!target || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) {
    return '/'
  }
  const pathname = target.split(/[?#]/, 1)[0] ?? '/'
  return isPublicPath(pathname) ? '/' : target
}

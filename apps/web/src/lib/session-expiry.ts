import type { QueryClient } from '@tanstack/react-query'
import { clearCsrfToken, getCsrfToken } from './csrf'
import { isPublicPath } from './public-paths'

export interface SessionExpiryDeps {
  queryClient: QueryClient
  /** Current location: pathname plus search and hash. */
  getLocation: () => { pathname: string; href: string }
  /**
   * Navigate (replacing history) to /login. With a `redirect` the user returns
   * there after signing in again; `expired` is true when this tab held a
   * session, so the login page can explain why.
   */
  navigateToLogin: (redirect: string | undefined, expired: boolean) => Promise<unknown> | void
  /** Tells the other tabs that this tab found the session gone. */
  announceExpired?: () => void
}

export interface SessionExpiryHandlers {
  /**
   * Run whenever a call reports Code.Unauthenticated: the session expired or
   * was revoked. The user returns to the current page after signing in again.
   */
  expired: () => void
  /**
   * Run when another tab signed out on purpose: this tab leaves as well, but
   * without offering to come back, since nothing expired.
   */
  signedOutElsewhere: () => void
}

/**
 * Builds the session-ending handlers. Each drops every cached server response
 * and the CSRF token, so no protected data stays on screen or in memory, then
 * sends the user to /login exactly once however many calls fail together. On
 * public pages (including /login itself) they only clear state, so they can
 * never loop.
 */
export function createSessionExpiryHandlers({
  queryClient,
  getLocation,
  navigateToLogin,
  announceExpired,
}: SessionExpiryDeps): SessionExpiryHandlers {
  let redirecting = false

  function leave(keepPlace: boolean): void {
    const hadSession = getCsrfToken() !== undefined
    clearCsrfToken()
    queryClient.clear()
    if (keepPlace && hadSession) announceExpired?.()

    const { pathname, href } = getLocation()
    if (redirecting || isPublicPath(pathname)) return

    redirecting = true
    const navigation = keepPlace ? navigateToLogin(href, hadSession) : navigateToLogin(undefined, false)
    void Promise.resolve(navigation).finally(() => {
      redirecting = false
    })
  }

  return { expired: () => leave(true), signedOutElsewhere: () => leave(false) }
}

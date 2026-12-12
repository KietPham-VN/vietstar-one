import type { QueryClient } from '@tanstack/react-query'
import { clearCsrfToken, getCsrfToken } from './csrf'
import { isPublicPath } from './public-paths'

export interface SessionExpiryDeps {
  queryClient: QueryClient
  /** Current location: pathname plus search and hash. */
  getLocation: () => { pathname: string; href: string }
  /**
   * Navigate (replacing history) to /login?redirect=<redirect>. `expired` is
   * true when this tab held a session, so the login page can explain why.
   */
  navigateToLogin: (redirect: string, expired: boolean) => Promise<unknown> | void
}

/**
 * Builds the handler run whenever a call reports Code.Unauthenticated: it
 * drops every cached server response and the CSRF token, then sends the user
 * to /login exactly once. On public pages (including /login itself) it only
 * clears state, so it can never loop.
 */
export function createSessionExpiryHandler({ queryClient, getLocation, navigateToLogin }: SessionExpiryDeps) {
  let redirecting = false

  return function handleSessionExpired(): void {
    const hadSession = getCsrfToken() !== undefined
    clearCsrfToken()
    queryClient.clear()

    const { pathname, href } = getLocation()
    if (redirecting || isPublicPath(pathname)) return

    redirecting = true
    void Promise.resolve(navigateToLogin(href, hadSession)).finally(() => {
      redirecting = false
    })
  }
}

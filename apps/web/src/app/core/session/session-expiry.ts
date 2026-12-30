import { inject, Injectable, type Provider } from '@angular/core'
import { Router } from '@angular/router'
import { SESSION_HOOKS, type SessionHooks } from '../api/api-transport'
import { CsrfToken } from '../api/csrf'
import { QueryClient } from '../query/query-client'
import { isPublicPath } from '../routing/public-paths'
import { recordSessionActivity } from './session-activity'
import { announceSessionEvent } from './session-broadcast'

export interface SessionExpiryDeps {
  queryClient: Pick<QueryClient, 'clear'>
  csrf: CsrfToken
  /** Current location: pathname plus search and hash. */
  getLocation: () => { pathname: string; href: string }
  /**
   * Navigate (replacing history) to /login. With a `redirect` the user returns
   * there after signing in again; `expired` is true when this tab held a
   * session, so the login page can explain why.
   */
  navigateToLogin: (redirect: string | undefined, expired: boolean) => Promise<unknown> | undefined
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
 * Drops this tab's session state: the CSRF token and every loaded response
 * (the current user goes with them). Returns whether the tab held a session.
 */
export function endLocalSession(csrf: CsrfToken, queryClient: Pick<QueryClient, 'clear'>): boolean {
  const hadSession = csrf.get() !== undefined
  csrf.clear()
  queryClient.clear()
  return hadSession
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
  csrf,
  getLocation,
  navigateToLogin,
  announceExpired,
}: SessionExpiryDeps): SessionExpiryHandlers {
  let redirecting = false

  function leave(keepPlace: boolean): void {
    const hadSession = endLocalSession(csrf, queryClient)
    if (keepPlace && hadSession) announceExpired?.()

    const { pathname, href } = getLocation()
    if (redirecting || isPublicPath(pathname)) return

    redirecting = true
    const navigation = keepPlace ? navigateToLogin(href, hadSession) : navigateToLogin(undefined, false)
    void Promise.resolve(navigation).finally(() => {
      redirecting = false
    })
  }

  return {
    expired: () => {
      leave(true)
    },
    signedOutElsewhere: () => {
      leave(false)
    },
  }
}

/** The application's session-expiry handling (see createSessionExpiryHandlers). */
@Injectable({ providedIn: 'root' })
export class SessionExpiry implements SessionExpiryHandlers {
  private readonly router = inject(Router)
  private readonly handlers = createSessionExpiryHandlers({
    queryClient: inject(QueryClient),
    csrf: inject(CsrfToken),
    getLocation: () => {
      const href = this.router.url
      return { pathname: href.split(/[?#]/, 1)[0] ?? '/', href }
    },
    navigateToLogin: (redirect, expired) =>
      this.router.navigate(['/login'], {
        queryParams: { redirect, expired: expired || undefined },
        replaceUrl: true,
      }),
    announceExpired: () => {
      announceSessionEvent('expired')
    },
  })

  readonly expired = this.handlers.expired
  readonly signedOutElsewhere = this.handlers.signedOutElsewhere
}

/** The browser transport's session hooks: Unauthenticated starts the expiry handling, and every answered call is activity. */
export function provideSessionHooks(): Provider {
  return {
    provide: SESSION_HOOKS,
    useFactory: (): SessionHooks => {
      const expiry = inject(SessionExpiry)
      return {
        unauthenticated: () => {
          expiry.expired()
        },
        used: () => {
          recordSessionActivity()
        },
      }
    },
  }
}

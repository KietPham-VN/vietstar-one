import { DOCUMENT, inject, Injectable } from '@angular/core'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { CsrfToken } from '../api/csrf'
import { QueryClient } from '../query/query-client'
import { postLoginTarget } from '../routing/staff-routes'
import { CurrentUser } from './current-user'
import { forgetSignIn, pendingSignIn, rememberSignIn } from './pending-sign-in'

/** Leaves the application for a server endpoint; a seam for tests. */
@Injectable({ providedIn: 'root' })
export class BrowserNavigation {
  private readonly document = inject(DOCUMENT)

  assign(url: string): void {
    this.document.location.assign(url)
  }

  submit(form: HTMLFormElement): void {
    form.submit()
  }
}

/** The Keycloak sign-in address that returns to `redirect` (when it is a safe, existing staff page). */
export function signInUrl(redirect: string | undefined): string {
  return `/api/auth/login?returnUrl=${encodeURIComponent(postLoginTarget(redirect))}`
}

/** The Web Lock that lets one tab at a time leave for Keycloak's sign-in. */
export const SIGN_IN_LOCK = 'vietstar.sign-in'

/** How long a tab keeps the lock when its navigation does not replace the page (offline, blocked). */
export const SIGN_IN_LOCK_MS = 5_000

/**
 * Runs `leave` (a navigation to Keycloak) while holding the sign-in lock. Tabs whose session ended together would
 * otherwise reach Keycloak together without its cookie: each request opens its own Keycloak login session, the
 * cookie of the last one wins, and the other tabs' sign-in forms start over after the password. Holding the lock
 * until the page is replaced lets the first tab bring back Keycloak's cookie before the next one leaves, so the
 * tabs share one login session and the others finish on their own once one signs in. Without Web Locks, leaves at
 * once.
 */
export function leaveOneTabAtATime(
  locks: Pick<LockManager, 'request'> | undefined,
  leave: () => void,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): void {
  let left = false
  const go = () => {
    if (left) return
    left = true
    leave()
  }
  if (!locks) {
    go()
    return
  }
  locks
    .request(SIGN_IN_LOCK, async () => {
      go()
      await wait(SIGN_IN_LOCK_MS)
    })
    .catch(go)
}

/** Keycloak's "update password" action, then back to the profile. */
export const CHANGE_PASSWORD_URL = `/api/auth/change-password?returnUrl=${encodeURIComponent('/profile')}`

/**
 * Sign-in, password change and sign-out through the ASP.NET Core BFF and
 * Keycloak. The application never handles a password: Keycloak's themed
 * pages do.
 */
@Injectable({ providedIn: 'root' })
export class AuthFlow {
  private readonly document = inject(DOCUMENT)
  private readonly navigation = inject(BrowserNavigation)
  private readonly csrf = inject(CsrfToken)
  private readonly queries = inject(QueryClient)
  private readonly currentUser = inject(CurrentUser)

  signIn(redirect: string | undefined): void {
    const target = postLoginTarget(redirect)
    rememberSignIn(this.storage(), target, Date.now())
    this.leave(signInUrl(target))
  }

  /**
   * After a refused callback: signs in once more for this tab's own target and
   * returns true, or returns false when that was already tried (no loop).
   */
  retrySignIn(): boolean {
    const pending = pendingSignIn(this.storage(), Date.now())
    if (!pending || pending.retried) return false
    rememberSignIn(this.storage(), pending.target, Date.now(), true)
    this.leave(signInUrl(pending.target))
    return true
  }

  private leave(url: string): void {
    leaveOneTabAtATime(this.document.defaultView?.navigator.locks, () => {
      this.navigation.assign(url)
    })
  }

  /**
   * Called once this tab is signed in at `url`: forgets the tab's pending
   * sign-in and returns the tab's own target when it landed elsewhere (another
   * tab's page, after concurrent sign-ins), checked against the permissions.
   */
  landedAt(url: string, permissions: readonly EffectivePermission[]): string | undefined {
    const pending = pendingSignIn(this.storage(), Date.now())
    forgetSignIn(this.storage())
    if (!pending) return undefined
    const target = postLoginTarget(pending.target, permissions)
    return target === url ? undefined : target
  }

  private storage(): Storage | undefined {
    try {
      return this.document.defaultView?.sessionStorage
    } catch {
      return undefined
    }
  }

  changePassword(): void {
    this.navigation.assign(CHANGE_PASSWORD_URL)
  }

  /**
   * Signs out with a normal form POST (the server revokes the session, then
   * redirects through Keycloak's end-session to `/login?state=signed-out`).
   * This tab drops its state first. The other tabs are told on that landing
   * page, once Keycloak's session is over: told now, a tab sent to sign in
   * would still find the SSO session and be signed in again.
   */
  signOut(returnUrl?: string): void {
    const token = this.csrf.get() ?? ''
    const form = this.document.createElement('form')
    form.method = 'post'
    form.action = '/api/auth/logout'
    form.hidden = true
    const field = (name: string, value: string) => {
      const input = this.document.createElement('input')
      input.type = 'hidden'
      input.name = name
      input.value = value
      form.appendChild(input)
    }
    field('csrf', token)
    if (returnUrl) field('returnUrl', returnUrl)
    this.document.body.appendChild(form)
    this.csrf.clear()
    this.queries.clear()
    this.currentUser.set(null)
    this.navigation.submit(form)
  }
}

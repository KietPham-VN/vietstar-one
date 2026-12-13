import { DOCUMENT, inject, Injectable } from '@angular/core'
import { CsrfToken } from '../api/csrf'
import { QueryClient } from '../query/query-client'
import { postLoginTarget } from '../routing/staff-routes'
import { CurrentUser } from './current-user'
import { announceSessionEvent } from './session-broadcast'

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
    this.navigation.assign(signInUrl(redirect))
  }

  changePassword(): void {
    this.navigation.assign(CHANGE_PASSWORD_URL)
  }

  /**
   * Signs out with a normal form POST (the server revokes the session, then
   * redirects through Keycloak's end-session to `/`). This tab drops its
   * state first and tells the other tabs, which leave without a return address.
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
    announceSessionEvent('signed-out')
    this.navigation.submit(form)
  }
}

import { Injectable } from '@angular/core'

export const CSRF_HEADER = 'x-vietstar-csrf'

/**
 * The CSRF token from AuthService.GetCurrentUser. It lives only in memory:
 * never in localStorage, sessionStorage or a cookie the client reads. A page
 * reload obtains a fresh one, since GetCurrentUser does not require it. One
 * instance per application (and per server request), never module state.
 */
@Injectable({ providedIn: 'root' })
export class CsrfToken {
  private token: string | undefined

  get(): string | undefined {
    return this.token
  }

  set(token: string): void {
    this.token = token === '' ? undefined : token
  }

  clear(): void {
    this.token = undefined
  }
}

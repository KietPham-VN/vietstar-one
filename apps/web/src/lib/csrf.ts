// The CSRF token lives only in module memory. It is never written to
// localStorage, sessionStorage or cookies; a page reload obtains a fresh one
// from AuthService.GetCurrentUser, which does not require it.

export const CSRF_HEADER = 'x-vietstar-csrf'

let csrfToken: string | undefined

export function getCsrfToken(): string | undefined {
  return csrfToken
}

export function setCsrfToken(token: string): void {
  csrfToken = token === '' ? undefined : token
}

export function clearCsrfToken(): void {
  csrfToken = undefined
}

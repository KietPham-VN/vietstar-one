/**
 * The sign-in this tab started, kept in the tab's own session storage.
 *
 * When several tabs leave for Keycloak at the same moment (an expired session
 * sends every open tab to sign in), Keycloak can finish one tab's sign-in with
 * another tab's authorization request: that tab lands on the other tab's page,
 * and the other tab's callback is then a replay, which the server refuses. Only
 * the tab knows where it was going, so it remembers it here: a refused callback
 * retries once with this tab's own target, and a landing elsewhere moves on to it.
 */
export interface PendingSignIn {
  readonly target: string
  readonly startedAt: number
  readonly retried: boolean
}

const KEY = 'vietstar.pending-sign-in'
/** The server's limit for completing a sign-in (RemoteAuthenticationTimeout). */
export const PENDING_SIGN_IN_MAX_AGE_MS = 15 * 60_000

export function rememberSignIn(storage: Storage | undefined, target: string, now: number, retried = false): void {
  const pending: PendingSignIn = { target, startedAt: now, retried }
  try {
    storage?.setItem(KEY, JSON.stringify(pending))
  } catch {
    // Storage can be unavailable (privacy modes); sign-in still works, without the recovery.
  }
}

export function pendingSignIn(storage: Storage | undefined, now: number): PendingSignIn | undefined {
  let raw: string | null | undefined
  try {
    raw = storage?.getItem(KEY)
  } catch {
    return undefined
  }
  if (!raw) return undefined
  try {
    const value = JSON.parse(raw) as Partial<PendingSignIn>
    if (typeof value.target !== 'string' || typeof value.startedAt !== 'number' || typeof value.retried !== 'boolean') {
      return undefined
    }
    if (now - value.startedAt > PENDING_SIGN_IN_MAX_AGE_MS || value.startedAt > now) return undefined
    return { target: value.target, startedAt: value.startedAt, retried: value.retried }
  } catch {
    return undefined
  }
}

export function forgetSignIn(storage: Storage | undefined): void {
  try {
    storage?.removeItem(KEY)
  } catch {
    // Nothing to forget without storage.
  }
}

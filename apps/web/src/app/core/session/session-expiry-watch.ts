import type { Duration } from '@bufbuild/protobuf/wkt'
import type { SessionLifetime } from '@vietstar/api-client/identity/auth'
import { listenForSessionActivity, lastSessionActivity } from './session-activity'
import { listenForSessionEvent } from './session-broadcast'

/**
 * Checked this long after the computed end, so the server has certainly
 * ended the session and the check cannot extend it.
 */
export const CHECK_MARGIN_MS = 2_000

export interface SessionDeadlines {
  /** Inactivity after which the server ends the session. */
  idleTimeoutMs: number
  /** When the session ends regardless of activity, as epoch milliseconds on this clock. */
  absoluteExpiresAt: number
}

function millis(duration: Duration | undefined): number | undefined {
  if (!duration) return undefined
  return Number(duration.seconds) * 1_000 + Math.floor(duration.nanos / 1_000_000)
}

/**
 * Converts the lifetime returned by GetCurrentUser, which is relative to the
 * response, into deadlines on this browser's clock. `receivedAt` is when the
 * response arrived: later than the server computed it, so the deadlines err
 * towards checking too late, never too early.
 */
export function sessionDeadlines(lifetime: SessionLifetime | undefined, receivedAt: number): SessionDeadlines | undefined {
  const idleTimeoutMs = millis(lifetime?.idleTimeout)
  const absoluteRemainingMs = millis(lifetime?.absoluteRemaining)
  if (!idleTimeoutMs || idleTimeoutMs <= 0 || absoluteRemainingMs === undefined) return undefined
  return { idleTimeoutMs, absoluteExpiresAt: receivedAt + absoluteRemainingMs }
}

/**
 * Milliseconds until the session should be checked: the earlier of the idle
 * end (last activity plus the idle timeout) and the absolute end, plus a
 * margin. Zero or less means the check is due.
 */
export function sessionCheckDelay(deadlines: SessionDeadlines, lastActivity: number, now: number): number {
  const end = Math.min(lastActivity + deadlines.idleTimeoutMs, deadlines.absoluteExpiresAt)
  return end + CHECK_MARGIN_MS - now
}

/**
 * Longest wait between two local re-evaluations. Timers stop while the device
 * sleeps and are throttled in background tabs, so the deadline is compared
 * with the wall clock at least this often; the comparison makes no call.
 */
export const MAX_WAIT_MS = 30_000

/**
 * Calls `check` once the session can have ended on the server: after the idle
 * timeout has passed since the last activity in any tab, or at the absolute
 * end. The check is an authenticated call (GetCurrentUser); when the session
 * is gone, its Code.Unauthenticated runs the global session-expiry handling,
 * and when another tab kept the session alive, its success is recorded as
 * activity and the wait starts over. Checking only after the deadline keeps
 * the watch from extending a session nobody uses.
 *
 * Also re-evaluates when the tab becomes visible again, regains focus or the
 * network, wakes from sleep, and checks at once when another tab announces
 * an expired session. Returns a function that stops watching.
 */
export function watchSessionExpiry(deadlines: SessionDeadlines, sessionStart: number, check: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined

  const evaluate = () => {
    clearTimeout(timer)
    const lastActivity = Math.max(lastSessionActivity() ?? 0, sessionStart)
    const delay = sessionCheckDelay(deadlines, lastActivity, Date.now())
    if (delay <= 0) {
      check()
      // If the check could not reach the server, try again later.
      timer = setTimeout(evaluate, MAX_WAIT_MS)
      return
    }
    timer = setTimeout(evaluate, Math.min(delay, MAX_WAIT_MS))
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') evaluate()
  }

  evaluate()
  const stopActivity = listenForSessionActivity(evaluate)
  const stopExpired = listenForSessionEvent('expired', check)
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', evaluate)
  window.addEventListener('online', evaluate)
  window.addEventListener('pageshow', evaluate)
  return () => {
    clearTimeout(timer)
    stopActivity()
    stopExpired()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', evaluate)
    window.removeEventListener('online', evaluate)
    window.removeEventListener('pageshow', evaluate)
  }
}

import { useEffect, useRef } from 'react'
import { listenForSessionActivity, lastSessionActivity } from '../lib/session-activity'
import { listenForSessionEvent } from '../lib/session-broadcast'
import { type SessionDeadlines, sessionCheckDelay } from '../lib/session-lifetime'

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
 * an expired session.
 */
export function useSessionExpiryWatch(deadlines: SessionDeadlines | undefined, sessionStart: number, check: () => void): void {
  const checkRef = useRef(check)
  useEffect(() => {
    checkRef.current = check
  }, [check])

  const idleTimeoutMs = deadlines?.idleTimeoutMs
  const absoluteExpiresAt = deadlines?.absoluteExpiresAt

  useEffect(() => {
    if (idleTimeoutMs === undefined || absoluteExpiresAt === undefined) return
    let timer: ReturnType<typeof setTimeout> | undefined

    const evaluate = () => {
      clearTimeout(timer)
      const lastActivity = Math.max(lastSessionActivity() ?? 0, sessionStart)
      const delay = sessionCheckDelay({ idleTimeoutMs, absoluteExpiresAt }, lastActivity, Date.now())
      if (delay <= 0) {
        checkRef.current()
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
    const stopExpired = listenForSessionEvent('expired', () => checkRef.current())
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
  }, [idleTimeoutMs, absoluteExpiresAt, sessionStart])
}

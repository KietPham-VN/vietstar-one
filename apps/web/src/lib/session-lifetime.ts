import type { Duration } from '@bufbuild/protobuf/wkt'
import type { SessionLifetime } from '@vietstar/api-client/identity/auth'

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

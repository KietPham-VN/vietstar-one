import { create } from '@bufbuild/protobuf'
import { DurationSchema } from '@bufbuild/protobuf/wkt'
import { SessionLifetimeSchema } from '@vietstar/api-client/identity/auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordSessionActivity } from './session-activity'
import { CHECK_MARGIN_MS, sessionCheckDelay, sessionDeadlines, watchSessionExpiry } from './session-expiry-watch'

// Ported from 213da57:apps/web/src/auth/use-session-expiry-watch.test.tsx. The
// legacy cases rendered the whole app; here the watch is driven directly and
// `check` stands in for the GetCurrentUser call whose Unauthenticated sends
// the user to sign-in (covered by session-expiry.spec.ts and the shell spec).

const IDLE_MS = 60_000

function watch(absoluteSeconds = 12 * 60 * 60) {
  const now = Date.now()
  const check = vi.fn()
  const stop = watchSessionExpiry({ idleTimeoutMs: IDLE_MS, absoluteExpiresAt: now + absoluteSeconds * 1_000 }, now, check)
  return { check, stop }
}

describe('session expiry watch', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: false }))
  afterEach(() => vi.useRealTimers())

  it('checks the session once the idle timeout has passed, without any interaction', async () => {
    const { check, stop } = watch()
    // Before the deadline nothing is checked: a check would keep the session alive.
    await vi.advanceTimersByTimeAsync(IDLE_MS - 5_000)
    expect(check).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(5_000 + CHECK_MARGIN_MS + 1_000)
    expect(check).toHaveBeenCalledTimes(1)
    stop()
  })

  it('waits longer when another tab used the session meanwhile', async () => {
    const { check, stop } = watch()
    await vi.advanceTimersByTimeAsync(IDLE_MS / 2)
    // Another tab's call, reported through localStorage.
    recordSessionActivity(Date.now())
    await vi.advanceTimersByTimeAsync(IDLE_MS / 2 + CHECK_MARGIN_MS + 1_000)
    expect(check).not.toHaveBeenCalled()
    stop()
  })

  it('checks at the absolute end even while the user is active', async () => {
    const { check, stop } = watch(30)
    for (let elapsed = 0; elapsed < 30_000; elapsed += 10_000) {
      recordSessionActivity(Date.now())
      await vi.advanceTimersByTimeAsync(10_000)
    }
    await vi.advanceTimersByTimeAsync(CHECK_MARGIN_MS + 1_000)
    expect(check).toHaveBeenCalled()
    stop()
  })

  it('checks at once when another tab reports an expired session', async () => {
    vi.useRealTimers()
    const { check, stop } = watch()
    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'expired' })
    await vi.waitFor(() => {
      expect(check).toHaveBeenCalledTimes(1)
    })
    otherTab.close()
    stop()
  })
})

const lifetime = (idleSeconds: number, absoluteSeconds: number, nanos = 0) =>
  create(SessionLifetimeSchema, {
    idleTimeout: create(DurationSchema, { seconds: BigInt(idleSeconds), nanos }),
    absoluteRemaining: create(DurationSchema, { seconds: BigInt(absoluteSeconds) }),
  })

describe('sessionDeadlines', () => {
  it('places the absolute end on this clock, relative to when the response arrived', () => {
    expect(sessionDeadlines(lifetime(1_800, 3_600, 500_000_000), 10_000)).toEqual({
      idleTimeoutMs: 1_800_500,
      absoluteExpiresAt: 3_610_000,
    })
  })

  it('has no deadlines without a usable lifetime', () => {
    expect(sessionDeadlines(undefined, 0)).toBeUndefined()
    expect(sessionDeadlines(lifetime(0, 3_600), 0)).toBeUndefined()
    expect(sessionDeadlines(create(SessionLifetimeSchema, { idleTimeout: { seconds: 60n } }), 0)).toBeUndefined()
  })
})

describe('sessionCheckDelay', () => {
  const deadlines = { idleTimeoutMs: 60_000, absoluteExpiresAt: 1_000_000 }

  it('waits until the idle timeout has passed since the last activity, plus a margin', () => {
    expect(sessionCheckDelay(deadlines, 100_000, 100_000)).toBe(60_000 + CHECK_MARGIN_MS)
    expect(sessionCheckDelay(deadlines, 100_000, 130_000)).toBe(30_000 + CHECK_MARGIN_MS)
    expect(sessionCheckDelay(deadlines, 100_000, 160_000 + CHECK_MARGIN_MS)).toBe(0)
  })

  it('never waits past the absolute end', () => {
    expect(sessionCheckDelay(deadlines, 990_000, 990_000)).toBe(10_000 + CHECK_MARGIN_MS)
  })

  it('is due at once after the device slept past the deadline', () => {
    expect(sessionCheckDelay(deadlines, 100_000, 5_000_000)).toBeLessThan(0)
  })
})

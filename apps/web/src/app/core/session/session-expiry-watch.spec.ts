import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordSessionActivity } from './session-activity'
import { watchSessionExpiry } from './session-expiry-watch'
import { CHECK_MARGIN_MS } from './session-lifetime'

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

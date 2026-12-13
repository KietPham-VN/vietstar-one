import { Code, ConnectError } from '@connectrpc/connect'
import { act, screen, waitFor } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { clearCsrfToken } from '../lib/csrf'
import { recordSessionActivity } from '../lib/session-activity'
import { CHECK_MARGIN_MS } from '../lib/session-lifetime'
import { createTestApp, currentUser, renderApp } from '../test/render-app'

const IDLE_MS = 60_000

/** A backend whose session ends once `expire()` is called; the current user carries the session lifetime. */
function sessionBackend(absoluteSeconds = 12 * 60 * 60) {
  let alive = true
  const getCurrentUser = vi.fn(() => {
    if (!alive) throw new ConnectError('session expired', Code.Unauthenticated)
    return currentUser([], undefined, {
      idleTimeout: { seconds: BigInt(IDLE_MS / 1_000) },
      absoluteRemaining: { seconds: BigInt(absoluteSeconds) },
    })
  })
  const app = createTestApp('/profile?tab=password#security', (router) => {
    router.service(AuthService, { getCurrentUser })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
  })
  return { app, getCurrentUser, expire: () => (alive = false) }
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('session expiry watch', () => {
  beforeEach(() => {
    clearCsrfToken()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends the user to sign-in once the idle timeout has passed, without any interaction', async () => {
    const { app, getCurrentUser, expire } = sessionBackend()
    renderApp(app)
    await screen.findByRole('heading', { name: 'Hồ sơ của tôi', level: 1 })
    const callsAfterLoad = getCurrentUser.mock.calls.length
    expire()

    // Before the deadline nothing is checked: a check would keep the session alive.
    await advance(IDLE_MS - 5_000)
    expect(getCurrentUser.mock.calls.length).toBe(callsAfterLoad)

    await advance(5_000 + CHECK_MARGIN_MS + 1_000)
    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
    expect(app.router.state.location.search).toEqual({ redirect: '/profile?tab=password#security', expired: true })
    expect(await screen.findByTestId('session-expired')).toHaveTextContent('Phiên làm việc đã hết hạn')
    expect(app.queryClient.getQueryCache().getAll()).toHaveLength(0)
  })

  it('waits longer when another tab used the session meanwhile', async () => {
    const { app, getCurrentUser } = sessionBackend()
    renderApp(app)
    await screen.findByRole('heading', { name: 'Hồ sơ của tôi', level: 1 })
    const callsAfterLoad = getCurrentUser.mock.calls.length

    await advance(IDLE_MS / 2)
    // Another tab's call, reported through localStorage.
    recordSessionActivity(Date.now())
    await advance(IDLE_MS / 2 + CHECK_MARGIN_MS + 1_000)
    expect(getCurrentUser.mock.calls.length).toBe(callsAfterLoad)
    expect(app.router.state.location.pathname).toBe('/profile')
  })

  it('checks at the absolute end even while the user is active', async () => {
    const { app, expire } = sessionBackend(30)
    renderApp(app)
    await screen.findByRole('heading', { name: 'Hồ sơ của tôi', level: 1 })
    expire()

    await advance(30_000 + CHECK_MARGIN_MS + 1_000)
    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
  })

  it('checks at once when another tab reports an expired session', async () => {
    const { app, expire } = sessionBackend()
    renderApp(app)
    await screen.findByRole('heading', { name: 'Hồ sơ của tôi', level: 1 })
    expire()

    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'expired' })
    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
    expect(app.router.state.location.search).toMatchObject({ expired: true })
    otherTab.close()
  })
})

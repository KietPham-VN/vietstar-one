import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { CsrfToken } from '../api/csrf'
import { announceSessionEvent, listenForSessionEvent } from './session-broadcast'
import { createSessionExpiryHandlers, type SessionExpiryDeps } from './session-expiry'

// Ported from apps/web/src/lib/session-expiry.test.tsx (handler and
// broadcast cases). The two "in the app" cases are covered against the
// Angular router in app/features/auth/session-expiry-app.spec.ts.

type NavigateToLogin = SessionExpiryDeps['navigateToLogin']

const waitFor = async (check: () => void, timeout = 2_000) => {
  const start = Date.now()
  for (;;) {
    try {
      check()
      return
    } catch (error) {
      if (Date.now() - start > timeout) throw error
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
}

function handlersAt(href: string, csrfToken?: string, overrides: { navigateToLogin?: Mock<NavigateToLogin> } = {}) {
  const cache = new Map([['secret', 'cached']])
  const queryClient = {
    clear: () => {
      cache.clear()
    },
  }
  const csrf = new CsrfToken()
  if (csrfToken) csrf.set(csrfToken)
  const navigateToLogin = overrides.navigateToLogin ?? vi.fn<NavigateToLogin>()
  const announceExpired = vi.fn()
  const pathname = href.split(/[?#]/, 1)[0] ?? '/'
  const handlers = createSessionExpiryHandlers({
    queryClient,
    csrf,
    getLocation: () => ({ pathname, href }),
    navigateToLogin,
    announceExpired,
  })
  return { cache, csrf, navigateToLogin, announceExpired, handlers }
}

describe('createSessionExpiryHandlers', () => {
  it('clears cache and CSRF and redirects once even when many calls fail together', () => {
    let release: () => void = () => undefined
    const navigateToLogin = vi.fn<NavigateToLogin>(() => new Promise<void>((resolve) => (release = resolve)))
    const { cache, csrf, handlers } = handlersAt('/admin/users?q=an', 'csrf-1', { navigateToLogin })

    handlers.expired()
    handlers.expired()
    handlers.expired()

    expect(navigateToLogin).toHaveBeenCalledTimes(1)
    expect(navigateToLogin).toHaveBeenCalledWith('/admin/users?q=an', true)
    expect(cache.get('secret')).toBeUndefined()
    expect(csrf.get()).toBeUndefined()
    release()
  })

  it('keeps the query string and fragment of the page to return to', () => {
    const { navigateToLogin, handlers } = handlersAt('/admin/products?status=draft#photos', 'csrf-1')
    handlers.expired()
    expect(navigateToLogin).toHaveBeenCalledWith('/admin/products?status=draft#photos', true)
  })

  it('tells the other tabs only when this tab held a session', () => {
    const first = handlersAt('/dashboard', 'csrf-1')
    first.handlers.expired()
    expect(first.announceExpired).toHaveBeenCalledTimes(1)

    // No CSRF token: this tab never knew a session, so nothing expired.
    const second = handlersAt('/dashboard')
    second.handlers.expired()
    expect(second.announceExpired).not.toHaveBeenCalled()
    expect(second.navigateToLogin).toHaveBeenCalledWith('/dashboard', false)
  })

  it('never redirects from public pages such as /login', () => {
    const { cache, navigateToLogin, handlers } = handlersAt('/login?redirect=%2F')
    handlers.expired()
    handlers.signedOutElsewhere()
    expect(navigateToLogin).not.toHaveBeenCalled()
    expect(cache.get('secret')).toBeUndefined()
  })

  it('leaves without a return address or expiry notice when another tab signed out', () => {
    const { cache, csrf, navigateToLogin, announceExpired, handlers } = handlersAt('/admin/users?q=an', 'csrf-1')
    handlers.signedOutElsewhere()
    expect(navigateToLogin).toHaveBeenCalledWith(undefined, false)
    expect(announceExpired).not.toHaveBeenCalled()
    expect(cache.get('secret')).toBeUndefined()
    expect(csrf.get()).toBeUndefined()
  })
})

describe('session events between tabs', () => {
  beforeEach(() => vi.useRealTimers())

  it('runs a handler for the event another tab announces, and only for it', async () => {
    const onSignedOut = vi.fn()
    const onExpired = vi.fn()
    const stopSignedOut = listenForSessionEvent('signed-out', onSignedOut)
    const stopExpired = listenForSessionEvent('expired', onExpired)
    // Another tab: its own channel instance with the same name.
    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'signed-out' })
    otherTab.postMessage({ type: 'something-else' })
    await waitFor(() => {
      expect(onSignedOut).toHaveBeenCalledTimes(1)
    })
    expect(onExpired).not.toHaveBeenCalled()
    otherTab.postMessage({ type: 'expired' })
    await waitFor(() => {
      expect(onExpired).toHaveBeenCalledTimes(1)
    })
    expect(onSignedOut).toHaveBeenCalledTimes(1)
    otherTab.close()
    stopSignedOut()
    stopExpired()
  })

  it('does not run it for an event announced by the same tab', async () => {
    const onSignedOut = vi.fn()
    const stop = listenForSessionEvent('signed-out', onSignedOut)
    const otherTab = new BroadcastChannel('vietstar.session')
    const received = new Promise<MessageEvent>((resolve) => {
      otherTab.addEventListener('message', resolve, { once: true })
    })
    announceSessionEvent('signed-out')
    expect((await received).data).toEqual({ type: 'signed-out' })
    expect(onSignedOut).not.toHaveBeenCalled()
    otherTab.close()
    stop()
  })
})

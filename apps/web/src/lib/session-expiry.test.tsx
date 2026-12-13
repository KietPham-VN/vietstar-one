import { Code, ConnectError } from '@connectrpc/connect'
import { QueryClient } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { beforeEach, describe, expect, it, type Mock, vi } from 'vite-plus/test'
import { createTestApp, renderApp } from '../test/render-app'
import { clearCsrfToken, getCsrfToken, setCsrfToken } from './csrf'
import { announceSessionEvent, listenForSessionEvent } from './session-broadcast'
import { createSessionExpiryHandlers, type SessionExpiryDeps } from './session-expiry'

type NavigateToLogin = SessionExpiryDeps['navigateToLogin']

function handlersAt(href: string, overrides: { navigateToLogin?: Mock<NavigateToLogin> } = {}) {
  const queryClient = new QueryClient()
  queryClient.setQueryData(['secret'], 'cached')
  const navigateToLogin = overrides.navigateToLogin ?? vi.fn<NavigateToLogin>()
  const announceExpired = vi.fn()
  const pathname = href.split(/[?#]/, 1)[0]!
  const handlers = createSessionExpiryHandlers({
    queryClient,
    getLocation: () => ({ pathname, href }),
    navigateToLogin,
    announceExpired,
  })
  return { queryClient, navigateToLogin, announceExpired, handlers }
}

describe('createSessionExpiryHandlers', () => {
  beforeEach(() => clearCsrfToken())

  it('clears cache and CSRF and redirects once even when many calls fail together', async () => {
    setCsrfToken('csrf-1')
    let release: () => void = () => {}
    const navigateToLogin = vi.fn<NavigateToLogin>(() => new Promise<void>((resolve) => (release = resolve)))
    const { queryClient, handlers } = handlersAt('/admin/users?q=an', { navigateToLogin })

    handlers.expired()
    handlers.expired()
    handlers.expired()

    expect(navigateToLogin).toHaveBeenCalledTimes(1)
    expect(navigateToLogin).toHaveBeenCalledWith('/admin/users?q=an', true)
    expect(queryClient.getQueryData(['secret'])).toBeUndefined()
    expect(getCsrfToken()).toBeUndefined()
    release()
  })

  it('keeps the query string and fragment of the page to return to', () => {
    setCsrfToken('csrf-1')
    const { navigateToLogin, handlers } = handlersAt('/admin/products?status=draft#photos')

    handlers.expired()

    expect(navigateToLogin).toHaveBeenCalledWith('/admin/products?status=draft#photos', true)
  })

  it('tells the other tabs only when this tab held a session', () => {
    setCsrfToken('csrf-1')
    const first = handlersAt('/dashboard')
    first.handlers.expired()
    expect(first.announceExpired).toHaveBeenCalledTimes(1)

    // No CSRF token: this tab never knew a session, so nothing expired.
    const second = handlersAt('/dashboard')
    second.handlers.expired()
    expect(second.announceExpired).not.toHaveBeenCalled()
    expect(second.navigateToLogin).toHaveBeenCalledWith('/dashboard', false)
  })

  it('never redirects from public pages such as /login', () => {
    const { queryClient, navigateToLogin, handlers } = handlersAt('/login?redirect=%2F')

    handlers.expired()
    handlers.signedOutElsewhere()

    expect(navigateToLogin).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(['secret'])).toBeUndefined()
  })

  it('leaves without a return address or expiry notice when another tab signed out', () => {
    setCsrfToken('csrf-1')
    const { queryClient, navigateToLogin, announceExpired, handlers } = handlersAt('/admin/users?q=an')

    handlers.signedOutElsewhere()

    expect(navigateToLogin).toHaveBeenCalledWith(undefined, false)
    expect(announceExpired).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(['secret'])).toBeUndefined()
    expect(getCsrfToken()).toBeUndefined()
  })
})

describe('session expiry in the app', () => {
  beforeEach(() => clearCsrfToken())

  it('clears the query cache and navigates to /login exactly once, without looping', async () => {
    const getCurrentUser = vi.fn(() => {
      throw new ConnectError('unauthenticated', Code.Unauthenticated)
    })
    const app = createTestApp('/admin/users?q=an#results', (router) => {
      router.service(AuthService, { getCurrentUser })
    })
    app.queryClient.setQueryData(['previous-user-data'], 'secret')
    const navigate = vi.spyOn(app.router, 'navigate')

    renderApp(app)

    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
    expect(app.router.state.location.search).toEqual({ redirect: '/admin/users?q=an#results' })
    expect(app.queryClient.getQueryData(['previous-user-data'])).toBeUndefined()

    // Give any stray refetch a chance to trigger another redirect.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const loginNavigations = navigate.mock.calls.filter(([options]) => options.to === '/login')
    expect(loginNavigations).toHaveLength(1)
    expect(app.router.state.location.pathname).toBe('/login')
  })

  it('sends the other tabs to sign-in without a return address when one tab signs out', async () => {
    const app = createTestApp('/admin/users?q=an', () => {})
    setCsrfToken('csrf-1')
    app.queryClient.setQueryData(['previous-user-data'], 'secret')

    app.handleSignedOutElsewhere()

    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
    expect(app.router.state.location.search).toEqual({})
    expect(app.queryClient.getQueryData(['previous-user-data'])).toBeUndefined()
  })
})

describe('session events between tabs', () => {
  it('runs a handler for the event another tab announces, and only for it', async () => {
    const onSignedOut = vi.fn()
    const onExpired = vi.fn()
    const stopSignedOut = listenForSessionEvent('signed-out', onSignedOut)
    const stopExpired = listenForSessionEvent('expired', onExpired)
    // Another tab: its own channel instance with the same name.
    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'signed-out' })
    otherTab.postMessage({ type: 'something-else' })
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1))
    expect(onExpired).not.toHaveBeenCalled()
    otherTab.postMessage({ type: 'expired' })
    await waitFor(() => expect(onExpired).toHaveBeenCalledTimes(1))
    expect(onSignedOut).toHaveBeenCalledTimes(1)
    otherTab.close()
    stopSignedOut()
    stopExpired()
  })

  it('does not run it for an event announced by the same tab', async () => {
    const onSignedOut = vi.fn()
    const stop = listenForSessionEvent('signed-out', onSignedOut)
    const otherTab = new BroadcastChannel('vietstar.session')
    const received = new Promise<MessageEvent>((resolve) => otherTab.addEventListener('message', resolve, { once: true }))
    announceSessionEvent('signed-out')
    expect((await received).data).toEqual({ type: 'signed-out' })
    expect(onSignedOut).not.toHaveBeenCalled()
    otherTab.close()
    stop()
  })
})

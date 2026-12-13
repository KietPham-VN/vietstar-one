import { Code, ConnectError } from '@connectrpc/connect'
import { QueryClient } from '@tanstack/react-query'
import { waitFor } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { createTestApp, renderApp } from '../test/render-app'
import { clearCsrfToken, getCsrfToken, setCsrfToken } from './csrf'
import { announceSignOut, closeSessionChannel, listenForSignOut } from './session-broadcast'
import { createSessionExpiryHandler } from './session-expiry'

describe('createSessionExpiryHandler', () => {
  beforeEach(() => clearCsrfToken())

  it('clears cache and CSRF and redirects once even when many calls fail together', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['secret'], 'cached')
    setCsrfToken('csrf-1')
    let release: () => void = () => {}
    const navigateToLogin = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
    const handle = createSessionExpiryHandler({
      queryClient,
      getLocation: () => ({ pathname: '/admin/users', href: '/admin/users?q=an' }),
      navigateToLogin,
    })

    handle()
    handle()
    handle()

    expect(navigateToLogin).toHaveBeenCalledTimes(1)
    expect(navigateToLogin).toHaveBeenCalledWith('/admin/users?q=an', true)
    expect(queryClient.getQueryData(['secret'])).toBeUndefined()
    expect(getCsrfToken()).toBeUndefined()
    release()
  })

  it('never redirects from public pages such as /login', () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(['secret'], 'cached')
    const navigateToLogin = vi.fn()
    const handle = createSessionExpiryHandler({
      queryClient,
      getLocation: () => ({ pathname: '/login', href: '/login?redirect=%2F' }),
      navigateToLogin,
    })

    handle()
    handle()

    expect(navigateToLogin).not.toHaveBeenCalled()
    expect(queryClient.getQueryData(['secret'])).toBeUndefined()
  })
})

describe('session expiry in the app', () => {
  beforeEach(() => clearCsrfToken())

  it('clears the query cache and navigates to /login exactly once, without looping', async () => {
    const getCurrentUser = vi.fn(() => {
      throw new ConnectError('unauthenticated', Code.Unauthenticated)
    })
    const app = createTestApp('/admin/users?q=an', (router) => {
      router.service(AuthService, { getCurrentUser })
    })
    app.queryClient.setQueryData(['previous-user-data'], 'secret')
    const navigate = vi.spyOn(app.router, 'navigate')

    renderApp(app)

    await waitFor(() => expect(app.router.state.location.pathname).toBe('/login'))
    expect(app.router.state.location.search).toEqual({ redirect: '/admin/users?q=an' })
    expect(app.queryClient.getQueryData(['previous-user-data'])).toBeUndefined()

    // Give any stray refetch a chance to trigger another redirect.
    await new Promise((resolve) => setTimeout(resolve, 50))
    const loginNavigations = navigate.mock.calls.filter(([options]) => options.to === '/login')
    expect(loginNavigations).toHaveLength(1)
    expect(app.router.state.location.pathname).toBe('/login')
  })
})

describe('sign-out in another tab', () => {
  afterEach(() => closeSessionChannel())

  it('runs the session-expiry handling when another tab announces a sign-out', async () => {
    const onSignedOut = vi.fn()
    const stop = listenForSignOut(onSignedOut)
    // Another tab: its own channel instance with the same name.
    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'signed-out' })
    otherTab.postMessage({ type: 'something-else' })
    await waitFor(() => expect(onSignedOut).toHaveBeenCalledTimes(1))
    otherTab.close()
    stop()
  })

  it('does not run it for a sign-out announced by the same tab', async () => {
    const onSignedOut = vi.fn()
    const stop = listenForSignOut(onSignedOut)
    const otherTab = new BroadcastChannel('vietstar.session')
    const received = new Promise((resolve) => otherTab.addEventListener('message', resolve, { once: true }))
    announceSignOut()
    await received
    expect(onSignedOut).not.toHaveBeenCalled()
    otherTab.close()
    stop()
  })
})

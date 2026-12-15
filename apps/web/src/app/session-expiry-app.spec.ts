import { TestBed } from '@angular/core/testing'
import { NavigationStart, Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { PRELOAD_TIMEOUT_MS, preloadApp, renderApp } from '../testing/render-app'
import { CsrfToken } from './core/api/csrf'
import { QueryClient } from './core/query/query-client'
import { SessionExpiry } from './core/session/session-expiry'

// Ported from the "session expiry in the app" cases of 213da57:apps/web/src/lib/session-expiry.test.tsx.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

/** The session generation now; every loaded response belongs to it and is dropped when it changes. */
function sessionGeneration(): { client: QueryClient; before: number } {
  const client = TestBed.inject(QueryClient)
  return { client, before: client.generation() }
}

describe('session expiry in the app', () => {
  it('clears the query cache and navigates to /login exactly once, without looping', async () => {
    // The session ends while data is cached and the navigation is watched.
    const loginNavigations: string[] = []
    let session: ReturnType<typeof sessionGeneration> | undefined
    const getCurrentUser = vi.fn(() => {
      if (!session) {
        session = sessionGeneration()
        TestBed.inject(Router).events.subscribe((event) => {
          if (event instanceof NavigationStart && event.url.startsWith('/login')) loginNavigations.push(event.url)
        })
      }
      throw new ConnectError('unauthenticated', Code.Unauthenticated)
    })
    const app = await renderApp('/admin/users?q=an#results', (router) => {
      router.service(AuthService, { getCurrentUser })
    })
    const router = TestBed.inject(Router)

    await vi.waitFor(async () => {
      await app.stable()
      expect(router.url.startsWith('/login')).toBe(true)
    })
    expect(router.parseUrl(router.url).queryParams).toEqual({ redirect: '/admin/users?q=an#results' })
    expect(session?.client.generation()).toBeGreaterThan(session?.before ?? Infinity)

    // Give any stray refetch a chance to trigger another redirect.
    await new Promise((resolve) => setTimeout(resolve, 50))
    await app.stable()
    expect(loginNavigations).toHaveLength(1)
    expect(router.url.startsWith('/login')).toBe(true)
  })

  it('sends the other tabs to sign-in without a return address when one tab signs out', async () => {
    const app = await renderApp('/admin/users?q=an', () => undefined)
    TestBed.inject(CsrfToken).set('csrf-1')
    const session = sessionGeneration()
    const router = TestBed.inject(Router)

    TestBed.inject(SessionExpiry).signedOutElsewhere()

    await vi.waitFor(async () => {
      await app.stable()
      expect(router.parseUrl(router.url).root.children['primary']?.toString()).toBe('login')
    })
    expect(router.parseUrl(router.url).queryParams).toEqual({})
    expect(session.client.generation()).toBeGreaterThan(session.before)
  })
})

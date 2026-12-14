import { Code, ConnectError, createClient, createRouterTransport } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lastSessionActivity } from '../session/session-activity'
import { CSRF_HEADER, CsrfToken } from './csrf'
import { createAppInterceptors, originInterceptor, publicOnlyInterceptor } from './transport'

// Ported from 213da57:apps/web/src/lib/transport.test.ts. Sign-in moved to Keycloak:
// GetCurrentUser is now the only RPC that hands out the CSRF token, so it
// stands in for Login. The ChangePassword token-rotation case is dropped
// (ChangePassword returns UNIMPLEMENTED and is never called).

function setup(onUnauthenticated = vi.fn()) {
  const csrf = new CsrfToken()
  const seen: { method: string; csrf: string | null }[] = []
  let signedIn = false
  const transport = createRouterTransport(
    (router) => {
      router.service(SystemService, {
        ping: (_req, ctx) => {
          seen.push({ method: 'Ping', csrf: ctx.requestHeader.get(CSRF_HEADER) })
          return { message: 'pong', version: '0.1.0' }
        },
      })
      router.service(AuthService, {
        getCurrentUser: (_req, ctx) => {
          seen.push({ method: 'GetCurrentUser', csrf: ctx.requestHeader.get(CSRF_HEADER) })
          if (!signedIn) throw new ConnectError('unauthenticated', Code.Unauthenticated)
          return { user: { id: 'u-1', username: 'admin' }, csrfToken: 'csrf-1' }
        },
        logout: () => {
          throw new ConnectError('unauthenticated', Code.Unauthenticated)
        },
      })
    },
    { transport: { interceptors: createAppInterceptors(csrf, onUnauthenticated) } },
  )
  return {
    csrf,
    seen,
    signIn: () => (signedIn = true),
    auth: createClient(AuthService, transport),
    system: createClient(SystemService, transport),
    onUnauthenticated,
  }
}

/** Every key and value held in `storage`, as one string. */
function storedText(storage: Storage): string {
  let text = ''
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index) ?? ''
    text += `${key}=${storage.getItem(key) ?? ''};`
  }
  return text
}

describe('CSRF interceptor', () => {
  it('sends no CSRF header before the session is known and the returned token on every call after it', async () => {
    const { seen, auth, system, signIn } = setup()

    await system.ping({})
    signIn()
    await auth.getCurrentUser({})
    await system.ping({})

    expect(seen).toEqual([
      { method: 'Ping', csrf: null },
      { method: 'GetCurrentUser', csrf: null },
      { method: 'Ping', csrf: 'csrf-1' },
    ])
  })

  it('keeps no token when there is no session', async () => {
    const { seen, auth, system, csrf } = setup()
    await expect(auth.getCurrentUser({})).rejects.toThrow()
    await system.ping({})
    expect(csrf.get()).toBeUndefined()
    expect(seen.at(-1)).toEqual({ method: 'Ping', csrf: null })
  })

  it('never writes the token to web storage', async () => {
    const { auth, signIn } = setup()
    signIn()
    await auth.getCurrentUser({})
    expect(storedText(localStorage)).not.toContain('csrf-1')
    expect(storedText(sessionStorage)).not.toContain('csrf-1')
  })
})

describe('session expiry interceptor', () => {
  it('reports Unauthenticated from session-bound calls but not from public ones', async () => {
    const onUnauthenticated = vi.fn()
    const transport = createRouterTransport(
      (router) => {
        router.service(SystemService, {
          ping: () => {
            throw new ConnectError('unauthenticated', Code.Unauthenticated)
          },
        })
        router.service(AuthService, {
          logout: () => {
            throw new ConnectError('unauthenticated', Code.Unauthenticated)
          },
        })
      },
      { transport: { interceptors: createAppInterceptors(new CsrfToken(), onUnauthenticated) } },
    )

    await expect(createClient(SystemService, transport).ping({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(onUnauthenticated).not.toHaveBeenCalled()

    await expect(createClient(AuthService, transport).logout({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(onUnauthenticated).toHaveBeenCalledTimes(1)
  })
})

describe('session activity interceptor', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('records activity only for calls answered while the tab holds a session', async () => {
    const { auth, system, signIn } = setup()

    // A website visitor without a session leaves no record.
    await system.ping({})
    await expect(auth.getCurrentUser({})).rejects.toThrow()
    expect(lastSessionActivity()).toBeUndefined()

    const before = Date.now()
    signIn()
    await auth.getCurrentUser({})
    expect(lastSessionActivity()).toBeGreaterThanOrEqual(before)
  })

  it('does not count a call the server rejected for the missing session', async () => {
    const { auth, signIn } = setup()
    signIn()
    await auth.getCurrentUser({})
    const recorded = lastSessionActivity()

    await new Promise((resolve) => setTimeout(resolve, 5))
    await expect(auth.logout({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(lastSessionActivity()).toBe(recorded)
  })
})

describe('server-side rendering transport', () => {
  it('refuses every service but the public ones before the call leaves', async () => {
    const getCurrentUser = vi.fn(() => ({ csrfToken: 'never' }))
    const transport = createRouterTransport(
      (router) => {
        router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
        router.service(AuthService, { getCurrentUser })
      },
      { transport: { interceptors: [publicOnlyInterceptor] } },
    )
    await expect(createClient(SystemService, transport).ping({})).resolves.toMatchObject({ message: 'pong' })
    await expect(createClient(AuthService, transport).getCurrentUser({})).rejects.toMatchObject({ code: Code.PermissionDenied })
    expect(getCurrentUser).not.toHaveBeenCalled()
  })

  it('names the configured public origin, which the API requires for public calls', async () => {
    const seen: (string | null)[] = []
    const transport = createRouterTransport(
      (router) => {
        router.service(SystemService, {
          ping: (_request, context) => {
            seen.push(context.requestHeader.get('origin'))
            return { message: 'pong', version: '0.1.0' }
          },
        })
      },
      { transport: { interceptors: [publicOnlyInterceptor, originInterceptor('https://vietstar.example')] } },
    )
    await createClient(SystemService, transport).ping({})
    expect(seen).toEqual(['https://vietstar.example'])
  })
})

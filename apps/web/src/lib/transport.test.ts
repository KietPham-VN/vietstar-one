import { Code, ConnectError, createClient, createRouterTransport } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { CSRF_HEADER, clearCsrfToken, getCsrfToken } from './csrf'
import { lastSessionActivity } from './session-activity'
import { createAppInterceptors } from './transport'

function setup(onUnauthenticated = vi.fn()) {
  const seen: Array<{ method: string; csrf: string | null }> = []
  const transport = createRouterTransport(
    (router) => {
      router.service(SystemService, {
        ping: (_req, ctx) => {
          seen.push({ method: 'Ping', csrf: ctx.requestHeader.get(CSRF_HEADER) })
          return { message: 'pong', version: '0.1.0' }
        },
      })
      router.service(AuthService, {
        login: (req, ctx) => {
          seen.push({ method: 'Login', csrf: ctx.requestHeader.get(CSRF_HEADER) })
          if (req.password !== 'correct horse battery') {
            throw new ConnectError('invalid credentials', Code.Unauthenticated)
          }
          return { user: { id: 'u-1', username: req.identifier }, csrfToken: 'csrf-1' }
        },
        changePassword: () => ({ csrfToken: 'csrf-2' }),
        logout: () => {
          throw new ConnectError('unauthenticated', Code.Unauthenticated)
        },
      })
    },
    { transport: { interceptors: createAppInterceptors(onUnauthenticated) } },
  )
  return { seen, auth: createClient(AuthService, transport), system: createClient(SystemService, transport), onUnauthenticated }
}

describe('CSRF interceptor', () => {
  beforeEach(() => clearCsrfToken())

  it('sends no CSRF header before login and the returned token on every call after it', async () => {
    const { seen, auth, system } = setup()

    await system.ping({})
    await auth.login({ identifier: 'admin', password: 'correct horse battery' })
    await system.ping({})

    expect(seen).toEqual([
      { method: 'Ping', csrf: null },
      { method: 'Login', csrf: null },
      { method: 'Ping', csrf: 'csrf-1' },
    ])
  })

  it('keeps no token after a failed login', async () => {
    const { seen, auth, system } = setup()
    await expect(auth.login({ identifier: 'admin', password: 'wrong' })).rejects.toThrow()
    await system.ping({})
    expect(getCsrfToken()).toBeUndefined()
    expect(seen.at(-1)).toEqual({ method: 'Ping', csrf: null })
  })

  it('stores the rotated token returned by ChangePassword', async () => {
    const { seen, auth, system } = setup()
    await auth.login({ identifier: 'admin', password: 'correct horse battery' })
    await auth.changePassword({ currentPassword: 'a', newPassword: 'b' })
    await system.ping({})
    expect(seen.at(-1)).toEqual({ method: 'Ping', csrf: 'csrf-2' })
  })

  it('never writes the token to web storage', async () => {
    const { auth } = setup()
    await auth.login({ identifier: 'admin', password: 'correct horse battery' })
    expect(JSON.stringify({ ...localStorage })).not.toContain('csrf-1')
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('csrf-1')
  })
})

describe('session expiry interceptor', () => {
  beforeEach(() => clearCsrfToken())

  it('reports Unauthenticated from session-bound calls but not from Login', async () => {
    const { auth, onUnauthenticated } = setup()

    await expect(auth.login({ identifier: 'admin', password: 'wrong' })).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(onUnauthenticated).not.toHaveBeenCalled()

    await expect(auth.logout({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(onUnauthenticated).toHaveBeenCalledTimes(1)
  })
})

describe('session activity interceptor', () => {
  beforeEach(() => clearCsrfToken())

  it('records activity only for calls answered while the tab holds a session', async () => {
    const { auth, system } = setup()

    // A website visitor without a session leaves no record.
    await system.ping({})
    await expect(auth.login({ identifier: 'admin', password: 'wrong' })).rejects.toThrow()
    expect(lastSessionActivity()).toBeUndefined()

    const before = Date.now()
    await auth.login({ identifier: 'admin', password: 'correct horse battery' })
    expect(lastSessionActivity()).toBeGreaterThanOrEqual(before)
  })

  it('does not count a call the server rejected for the missing session', async () => {
    const { auth } = setup()
    await auth.login({ identifier: 'admin', password: 'correct horse battery' })
    const recorded = lastSessionActivity()

    await new Promise((resolve) => setTimeout(resolve, 5))
    await expect(auth.logout({})).rejects.toMatchObject({ code: Code.Unauthenticated })
    expect(lastSessionActivity()).toBe(recorded)
  })
})

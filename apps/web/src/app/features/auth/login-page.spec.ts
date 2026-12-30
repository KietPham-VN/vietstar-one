import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { byText, click, currentUser, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, renderApp } from '../../../testing/render-app'
import { pendingSignIn } from '../../core/session/pending-sign-in'
import { closeSessionChannel } from '../../core/session/session-broadcast'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
afterEach(() => {
  sessionStorage.clear()
  closeSessionChannel()
})

/** Collects the session events another tab would receive. */
function otherTab(): { events: string[]; close: () => void } {
  const channel = new BroadcastChannel('vietstar.session')
  const events: string[] = []
  channel.addEventListener('message', (message: MessageEvent<{ type: string }>) => events.push(message.data.type))
  return {
    events,
    close: () => {
      channel.close()
    },
  }
}

const signedOut = (router: Parameters<Parameters<typeof renderApp>[1]>[0]) => {
  router.service(AuthService, {
    getCurrentUser: () => {
      throw new ConnectError('signed out', Code.Unauthenticated)
    },
  })
}

describe('sign-in page', () => {
  it('leaves for Keycloak with the target and remembers it for this tab', async () => {
    const app = await renderApp('/login?redirect=%2Fprofile', signedOut)
    await findBy(app, () => {
      expect(app.assigned).toEqual(['/api/auth/login?returnUrl=%2Fprofile'])
    })
    expect(pendingSignIn(sessionStorage, Date.now())?.target).toBe('/profile')
    expect(app.root.querySelector('[data-testid="session-expired"]')).toBeNull()
  })

  it('explains an expired session until the user signs in again, then returns to the page they were on', async () => {
    const app = await renderApp('/login?redirect=%2Fadmin%2Fusers%3Fq%3Dan%23results&expired=true', signedOut)
    // Longer than the redirect of an ordinary visit takes.
    await new Promise((resolve) => setTimeout(resolve, 50))
    await app.stable()
    expect(app.assigned).toEqual([])
    expect(hasText(app.root, 'Phiên làm việc đã hết hạn')).toBe(true)
    expect(hasText(app.root, 'Đang chuyển đến trang đăng nhập…')).toBe(false)

    await click(app, byText(app.root, 'button', 'Đăng nhập lại'))
    await findBy(app, () => {
      expect(app.assigned).toEqual(['/api/auth/login?returnUrl=%2Fadmin%2Fusers%3Fq%3Dan%23results'])
    })
    expect(pendingSignIn(sessionStorage, Date.now())?.target).toBe('/admin/users?q=an#results')
    expect(hasText(app.root, 'Đang chuyển đến trang đăng nhập…')).toBe(true)
  })

  it('signs in at once when Back leads from the notice to a page that asks for a session', async () => {
    const app = await renderApp('/login?redirect=%2Fadmin%2Fusers&expired=true', signedOut)
    await findBy(app, () => byText(app.root, 'button', 'Đăng nhập lại'))
    await TestBed.inject(Router).navigateByUrl('/login?redirect=%2Fprofile')
    await findBy(app, () => {
      expect(app.assigned).toEqual(['/api/auth/login?returnUrl=%2Fprofile'])
    })
  })

  it("after a refused callback signs in once more for the tab's own target", async () => {
    sessionStorage.setItem('vietstar.pending-sign-in', JSON.stringify({ target: '/profile', startedAt: Date.now(), retried: false }))
    const first = await renderApp('/login?error=sign_in_failed', signedOut)
    await findBy(first, () => {
      expect(first.assigned).toEqual(['/api/auth/login?returnUrl=%2Fprofile'])
    })
    expect(pendingSignIn(sessionStorage, Date.now())?.retried).toBe(true)
  })

  it('shows the failure instead of looping when the retry was refused too', async () => {
    sessionStorage.setItem('vietstar.pending-sign-in', JSON.stringify({ target: '/profile', startedAt: Date.now(), retried: true }))
    const app = await renderApp('/login?error=sign_in_failed', signedOut)
    await findBy(app, () => {
      expect(hasText(app.root, 'Không thể hoàn tất đăng nhập')).toBe(true)
    })
    expect(app.assigned).toEqual([])
    expect(app.root.querySelector('[role="alert"]')).not.toBeNull()
  })
})

describe('sign-out landing and refused accounts', () => {
  it('tells the other tabs once Keycloak ended the session, then offers sign-in', async () => {
    const tab = otherTab()
    try {
      const app = await renderApp('/login?state=signed-out', signedOut)
      await findBy(app, () => {
        expect(tab.events).toEqual(['signed-out'])
        expect(app.assigned).toEqual(['/api/auth/login?returnUrl=%2Fdashboard'])
      })
    } finally {
      tab.close()
    }
  })

  it('tells no one when the browser still has a session (a forged landing link)', async () => {
    const tab = otherTab()
    try {
      const app = await renderApp('/login?state=signed-out', (router) => {
        router.service(AuthService, { getCurrentUser: () => currentUser([]) })
      })
      await findBy(app, () => {
        expect(app.assigned).toHaveLength(1)
      })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(tab.events).toEqual([])
    } finally {
      tab.close()
    }
  })

  it('explains an unavailable account without signing in again', async () => {
    sessionStorage.setItem('vietstar.pending-sign-in', JSON.stringify({ target: '/profile', startedAt: Date.now(), retried: false }))
    const app = await renderApp('/login?error=account_unavailable', signedOut)
    await findBy(app, () => {
      expect(hasText(app.root, 'Tài khoản không thể đăng nhập')).toBe(true)
    })
    expect(app.assigned).toEqual([])
  })

  it('explains an unreachable sign-in service without retrying, even with a pending sign-in', async () => {
    sessionStorage.setItem('vietstar.pending-sign-in', JSON.stringify({ target: '/profile', startedAt: Date.now(), retried: false }))
    const app = await renderApp('/login?error=provider_unavailable', signedOut)
    await findBy(app, () => {
      expect(hasText(app.root, 'Dịch vụ đăng nhập tạm thời gián đoạn')).toBe(true)
    })
    expect(app.assigned).toEqual([])
  })
})

describe('landing after a concurrent sign-in', () => {
  it("moves a tab that landed on another tab's page to its own target", async () => {
    sessionStorage.setItem(
      'vietstar.pending-sign-in',
      JSON.stringify({ target: '/admin/users?q=admin#results', startedAt: Date.now(), retried: false }),
    )
    const app = await renderApp('/profile', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser(['identity.users.read']) })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    await findBy(app, () => {
      expect(TestBed.inject(Router).url).toBe('/admin/users?q=admin#results')
    })
    expect(pendingSignIn(sessionStorage, Date.now())).toBeUndefined()
  })
})

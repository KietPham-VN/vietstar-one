import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { beforeAll, describe, expect, it } from 'vitest'
import { allByText, byText, currentUser, findBy, preloadApp, PRELOAD_TIMEOUT_MS, renderApp, type RenderedApp } from '../testing/render-app'
import { P } from './core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// An address that is no page, and the two short ones people type for the staff application: the staff keep their menu,
// a visitor gets the website's page.

/** Opens `path` with a session or without one, and counts how often the session was asked for. */
async function open(path: string, signedIn: boolean) {
  const asked: string[] = []
  const app = await renderApp(path, (router) => {
    router.service(AuthService, {
      getCurrentUser: () => {
        asked.push(path)
        if (signedIn) return currentUser([P.usersRead])
        throw new ConnectError('no session', Code.Unauthenticated)
      },
    })
  })
  return { app, asked }
}
const address = () => TestBed.inject(Router).url
const heading = (app: RenderedApp) => findBy(app, () => byText(app.root, 'main h1', 'Không tìm thấy trang'))
const staffMenus = (app: RenderedApp) => app.root.querySelectorAll('nav[aria-label="Điều hướng chính"]')

describe('the short staff addresses', () => {
  it.each(['/admin', '/operations'])('%s opens the dashboard with a session', async (path) => {
    const { app } = await open(path, true)
    await findBy(app, () => {
      expect(address()).toBe('/dashboard')
    })
    expect(staffMenus(app)).toHaveLength(1)
  })

  it.each(['/admin', '/operations'])('%s leads to sign-in without one, and to the dashboard afterwards', async (path) => {
    const { app } = await open(path, false)
    await findBy(app, () => {
      expect(address()).toMatch(/^\/login\?/)
    })
    expect(TestBed.inject(Router).parseUrl(address()).queryParams['redirect']).toBe('/dashboard')
  })
})

describe('a wrong address', () => {
  it.each(['/admin/khong-co', '/operations/branches/Q1/khong-co', '/pos/Q1/khong/co', '/dashboard/khong-co'])(
    'keeps the menu around %s and leads to the dashboard',
    async (path) => {
      const { app } = await open(path, true)
      await heading(app)
      expect(address()).toBe(path)
      expect(staffMenus(app)).toHaveLength(1)
      expect(byText(app.root, 'main a', 'Về trang tổng quan').getAttribute('href')).toBe('/dashboard')
      expect(app.root.querySelector('[data-testid="permission-denied"]')).toBeNull()
    },
  )

  it('keeps the menu for somebody this tab already knows, wherever the address points', async () => {
    const { app } = await open('/dashboard', true)
    await TestBed.inject(Router).navigateByUrl('/khong-co')
    await heading(app)
    expect(staffMenus(app)).toHaveLength(1)
  })

  it.each([
    ['/khong-co', 0],
    ['/admin/khong-co', 1],
  ])('shows a visitor the page of the website at %s', async (path, sessions) => {
    const { app, asked } = await open(path, false)
    await heading(app)
    expect(address()).toBe(path)
    expect(asked).toHaveLength(sessions)
    expect(staffMenus(app)).toHaveLength(0)
    expect(app.root.querySelectorAll('main')).toHaveLength(1)
    expect(allByText(app.root, 'vs-site-header nav a', 'Sản phẩm')).toHaveLength(1)
    expect(byText(app.root, 'main a', 'Xem sản phẩm').getAttribute('href')).toBe('/products')
    expect(byText(app.root, 'main a', 'Liên hệ Vietstar').getAttribute('href')).toBe('/contact')
  })
})

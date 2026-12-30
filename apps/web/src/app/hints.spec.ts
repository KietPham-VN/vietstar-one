import { AuthService } from '@vietstar/api-client/identity/auth'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import { SystemService } from '@vietstar/api-client/system'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { byText, click, currentUser, findBy, preloadApp, PRELOAD_TIMEOUT_MS, renderApp, tableByCaption } from '../testing/render-app'
import { P } from './core/identity/permissions'

/*
 * No page of the application gives the browser a hint of its own (#142): not on an element, nor on anything around it.
 * A native title is in no accessibility role and in no screenshot, so the attribute is what is looked for.
 */

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'

function appAt(path: string) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.leadsRead, P.photosManage, P.rolesRead]) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(RoleService, { listRoles: () => ({ roles: [] }) })
    router.service(SessionService, {
      listSessions: () => ({
        sessions: [
          { id: 's-1', kind: SessionKind.BROWSER, userAgent: FIREFOX, current: true },
          { id: 's-2', kind: SessionKind.BROWSER },
        ],
      }),
    })
  })
}

describe('native hints', () => {
  afterEach(() => {
    localStorage.clear()
  })

  it('are not on a permission of the profile, its row or anything around it, and the panel keeps its heading', async () => {
    const app = await appAt('/profile')
    const table = await findBy(app, () => tableByCaption(app.root, 'Quyền hiệu lực'))
    const cell = byText(table, 'td, th, span, p', 'Xem khách để lại số trên website')
    expect(cell.closest('tr')).not.toBeNull()
    expect(cell.closest('[title]')).toBeNull()
    expect(byText(app.root, 'h2', 'Quyền hiệu lực').closest('vs-panel')?.contains(table)).toBe(true)
    expect(document.querySelectorAll('[title]')).toHaveLength(0)
  })

  it.each(['/dashboard', '/sessions', '/admin/roles'])('are nowhere on %s', async (path) => {
    const app = await appAt(path)
    await findBy(app, () => {
      expect(app.root.querySelectorAll('h1')).toHaveLength(1)
      expect(app.root.querySelectorAll('.vs-skeleton')).toHaveLength(0)
    })
    expect(app.root.querySelector('[title]')).toBeNull()
  })

  it('are not on the collapsed navigation, whose icons keep their names', async () => {
    const app = await appAt('/dashboard')
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Thu gọn thanh điều hướng')))
    expect(byText(app.root, 'button', 'Mở rộng thanh điều hướng').getAttribute('aria-expanded')).toBe('false')
    const item = byText(app.root, 'nav a', 'Khách để lại số')
    expect(item.getAttribute('aria-label')).toBe('Khách để lại số')
    expect(app.root.querySelector('[title]')).toBeNull()
  })

  it('leave the browser identification of a session to a disclosure on the page', async () => {
    const app = await appAt('/sessions')
    const table = await findBy(app, () => tableByCaption(app.root, 'Phiên đăng nhập'))
    const [known, unknown] = table.querySelectorAll('tbody tr')
    expect(known?.textContent).toContain('Firefox 140 · Linux')
    const detail = known?.querySelector('details')
    expect(detail?.open).toBe(false)
    expect(detail?.querySelector('summary')?.textContent.trim()).toBe('Chi tiết trình duyệt của Firefox 140 · Linux')
    expect(detail?.querySelector('code')?.textContent).toBe(FIREFOX)
    expect(unknown?.textContent).toContain('Không rõ')
    expect(unknown?.querySelector('details')).toBeNull()
  })
})

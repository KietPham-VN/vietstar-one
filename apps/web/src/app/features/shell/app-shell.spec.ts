import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import { allByText, currentUser, findBy, hasText, renderApp, preloadApp, PRELOAD_TIMEOUT_MS } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// Ported from 213da57:apps/web/src/features/shell/app-shell.test.tsx and system-ping.test.ts.

async function appWith(path: string, codes: string[], scopeKind?: ScopeKind) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes, scopeKind) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
  })
}

describe('AppShell navigation', () => {
  it('hides the Users nav item without identity.users.read', async () => {
    const app = await appWith('/dashboard', [])
    await findBy(app, () => {
      expect(allByText(app.root, 'a', 'Tổng quan').length).toBeGreaterThan(0)
    })
    expect(allByText(app.root, 'a', 'Người dùng')).toHaveLength(0)
    expect(hasText(app.root, 'Quản trị truy cập (IAM)')).toBe(false)
  })

  it('shows the Users nav item with a global identity.users.read grant', async () => {
    const app = await appWith('/dashboard', [P.usersRead])
    await findBy(app, () => {
      expect(allByText(app.root, 'a', 'Người dùng').length).toBeGreaterThan(0)
    })
    expect(allByText(app.root, 'a', 'Nhật ký kiểm tra')).toHaveLength(0)
  })

  it('does not treat a non-global grant as holding the permission', async () => {
    const app = await appWith('/dashboard', [P.usersRead], ScopeKind.BRANCH)
    await findBy(app, () => {
      expect(allByText(app.root, 'a', 'Tổng quan').length).toBeGreaterThan(0)
    })
    expect(allByText(app.root, 'a', 'Người dùng')).toHaveLength(0)
  })

  it('shows the permission-denied state on a gated route', async () => {
    const app = await appWith('/admin/users', [])
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, 'Không có quyền truy cập')).toBe(true)
  })
})

describe('system ping', () => {
  it('uses the generated method and shows the server version', async () => {
    const app = await appWith('/dashboard', [])
    await findBy(app, () => {
      expect(hasText(app.root, 'Đã kết nối máy chủ phiên bản 0.1.0')).toBe(true)
    })
  })
})

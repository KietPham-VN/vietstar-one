import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  allByText,
  byText,
  click,
  currentUser,
  findBy,
  hasText,
  renderApp,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
} from '../../../testing/render-app'
import { permissionLabel } from '../../core/identity/labels'
import { P } from '../../core/identity/permissions'
import { QueryClient } from '../../core/query/query-client'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  sessionStorage.clear()
})

// Ported from 213da57:apps/web/src/features/shell/app-shell.test.tsx and system-ping.test.ts.

async function appWith(path: string, codes: string[], scopeKind?: ScopeKind) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes, scopeKind) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
  })
}

describe('AppShell navigation', () => {
  it('shows below the menu that it goes on, and hides the sign from assistive technology', async () => {
    const app = await appWith('/dashboard', Object.values(P))
    const nav = byText(app.root, 'nav', 'Điều hướng chính')
    const sign = app.root.querySelector('[data-testid="menu-more"]')
    expect(sign?.getAttribute('aria-hidden')).toBe('true')
    // jsdom has no layout: nothing is below until the menu is said to be higher than its frame.
    expect(sign?.classList.contains('invisible')).toBe(true)
    Object.defineProperty(nav, 'scrollHeight', { value: 400 })
    nav.dispatchEvent(new Event('scroll'))
    await app.stable()
    expect(sign?.classList.contains('invisible')).toBe(false)
  })

  it('keeps the account and the website in the account menu, out of the side menu', async () => {
    const app = await appWith('/dashboard', Object.values(P))
    const nav = await findBy(app, () => byText(app.root, 'nav', 'Điều hướng chính'))
    await click(app, byText(app.root, 'button', /Tài khoản$/))
    const links = [...document.querySelectorAll<HTMLAnchorElement>('[role="menu"] a')]
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/profile', '/sessions', '/'])
    for (const link of links) expect(allByText(nav, 'a', link.textContent.trim())).toHaveLength(0)
  })

  it('starts with every section folded, keeps what is opened in this tab, and opens the one of the page', async () => {
    const app = await appWith('/dashboard', [P.usersRead, P.branchesRead])
    const nav = await findBy(app, () => byText(app.root, 'nav', 'Điều hướng chính'))
    const title = (name: string) => byText(nav, 'button', name)
    const pages = () => [...nav.querySelectorAll('a')].map((link) => link.getAttribute('href'))
    expect(pages()).toEqual(['/dashboard'])
    expect(title('Quản trị truy cập').getAttribute('aria-expanded')).toBe('false')

    await click(app, title('Thiết lập cửa hàng'))
    expect(title('Thiết lập cửa hàng').getAttribute('aria-expanded')).toBe('true')
    expect(pages()).toEqual(['/dashboard', '/operations/branches'])
    expect(sessionStorage.getItem('vietstar.sidebar-open')).toBe('Thiết lập cửa hàng')

    // The collapsed rail has no titles to open a section with: it shows every page.
    await click(app, byText(app.root, 'button', 'Thu gọn thanh điều hướng'))
    expect(pages()).toEqual(['/dashboard', '/operations/branches', '/admin/users'])
    await click(app, byText(app.root, 'button', 'Mở rộng thanh điều hướng'))
    expect(pages()).toEqual(['/dashboard', '/operations/branches'])

    await TestBed.inject(Router).navigateByUrl('/admin/users/new')
    await app.stable()
    expect(pages()).toEqual(['/dashboard', '/operations/branches', '/admin/users'])
    // Folded around the open page, it stays folded, and its title says where the page is.
    await click(app, title('Quản trị truy cập'))
    expect(pages()).toEqual(['/dashboard', '/operations/branches'])
    expect(title('Quản trị truy cập').classList.contains('bg-sidebar-active')).toBe(true)
  })

  it('hides the Users nav item without identity.users.read', async () => {
    const app = await appWith('/dashboard', [])
    await findBy(app, () => {
      expect(allByText(app.root, 'a', 'Tổng quan').length).toBeGreaterThan(0)
    })
    expect(allByText(app.root, 'a', 'Người dùng')).toHaveLength(0)
    expect(hasText(app.root, 'Quản trị truy cập')).toBe(false)
  })

  it('shows the Users nav item with a global identity.users.read grant', async () => {
    const app = await appWith('/dashboard', [P.usersRead])
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Quản trị truy cập')))
    expect(allByText(app.root, 'a', 'Người dùng').length).toBeGreaterThan(0)
    expect(allByText(app.root, 'a', 'Nhật ký kiểm tra')).toHaveLength(0)
  })

  it('does not treat a non-global grant as holding the permission', async () => {
    const app = await appWith('/dashboard', [P.usersRead], ScopeKind.BRANCH)
    await findBy(app, () => {
      expect(allByText(app.root, 'a', 'Tổng quan').length).toBeGreaterThan(0)
    })
    expect(allByText(app.root, 'a', 'Người dùng')).toHaveLength(0)
    expect(hasText(app.root, 'Quản trị truy cập')).toBe(false)
  })

  it.each([
    [
      [P.branchesManage, P.branchesRead],
      ['Tổng quan', 'Chi nhánh', 'Thêm chi nhánh'],
    ],
    [[P.branchesManage], ['Tổng quan', 'Thêm chi nhánh']],
  ])('leaves a level the user may not open out of the breadcrumb (%j)', async (codes, expected) => {
    const app = await appWith('/operations/branches/new', codes)
    const trail = await findBy(app, () => byText(app.root, 'nav', 'Đường dẫn'))
    expect([...trail.querySelectorAll('li')].map((level) => level.querySelector('a, [aria-current]')?.textContent.trim())).toEqual(expected)
  })

  it('refuses the branch form to a reader instead of opening "new" as a branch', async () => {
    const app = await appWith('/operations/branches/new', [P.branchesRead])
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, `Quyền cần có: ${permissionLabel(P.branchesManage)}.`)).toBe(true)
  })

  it.each([
    ['/admin/users/new', P.usersRead, P.usersCreate],
    ['/admin/roles/new', P.rolesRead, P.rolesCreate],
    ['/admin/products/new', P.productsRead, P.productsCreate],
  ])('refuses %s to a reader instead of opening "new" as a record', async (path, read, create) => {
    const lookups: string[] = []
    const app = await renderApp(path, (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([read]) })
      const lookup = (id: string) => {
        lookups.push(id)
        return {}
      }
      router.service(UserService, { getUser: (req) => lookup(req.userId) })
      router.service(RoleService, { getRole: (req) => lookup(req.roleId) })
      router.service(ProductService, { getProduct: (req) => lookup(req.productId) })
    })
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, `Quyền cần có: ${permissionLabel(create)}.`)).toBe(true)
    expect(lookups).toEqual([])
  })

  it('shows the permission-denied state on a gated route', async () => {
    const app = await appWith('/admin/users', [])
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, 'Không có quyền truy cập')).toBe(true)
  })
})

describe('POS route guards', () => {
  it.each([
    ['/pos', P.ordersRead],
    ['/pos/Q1', P.ordersCreate],
    ['/pos/Q1/orders', P.ordersRead],
    ['/pos/Q1/preparation', P.ordersPrepare],
  ])('shows the permission-denied state at %s inside the POS frame, naming %s', async (path, code) => {
    const app = await appWith(path, [])
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, 'Thoát POS')).toBe(true)
    // The missing permission is named in words, never by its code.
    expect(hasText(app.root, `Quyền cần có: ${permissionLabel(code)}.`)).toBe(true)
    expect(hasText(app.root, code)).toBe(false)
  })
})

describe('direct addresses outside a role (implementation plan 06.1, section 6)', () => {
  const cashier = [P.branchesRead, P.menuRead, P.shiftsRead, P.shiftsOpen, P.ordersRead, P.ordersCreate, P.paymentsCollect]
  const barista = [P.branchesRead, P.ordersRead, P.ordersPrepare]
  const inventory = [P.branchesRead, P.ingredientsRead, P.stockRead, P.stockReceive]
  const manager = [P.branchesRead, P.menuRead, P.branchMenuManage, P.stockRead, P.ordersRead, P.reportsSales]

  it.each([
    ['a barista', '/pos/Q1', barista, P.ordersCreate, ScopeKind.GLOBAL],
    ['a branch manager', '/pos/Q1/preparation', manager, P.ordersPrepare, ScopeKind.GLOBAL],
    ['inventory staff', '/operations/figures', inventory, P.reportsSales, ScopeKind.GLOBAL],
    ['a cashier', '/operations/stock/receive', cashier, P.stockReceive, ScopeKind.GLOBAL],
    ['a barista', '/operations/menu/items/new', barista, P.menuManage, ScopeKind.GLOBAL],
    // A branch grant that names no branch counts nowhere (fail closed); operations/branch-access.spec.ts covers grants at a branch.
    ['a cashier granted at a branch', '/pos/Q1', cashier, P.ordersCreate, ScopeKind.BRANCH],
    ['inventory staff granted at a branch', '/operations/stock', inventory, P.stockRead, ScopeKind.BRANCH],
  ])('refuses %s at %s', async (_who, path, codes, missing, kind) => {
    const app = await appWith(path, codes, kind)
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(hasText(app.root, `Quyền cần có: ${permissionLabel(missing)}.`)).toBe(true)
  })
})

describe('staff route guards', () => {
  it('shows the permission-denied state as soon as a reload of the user drops the permission', async () => {
    let codes: string[] = [P.usersRead]
    const app = await renderApp('/admin/users', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
      router.service(UserService, { listUsers: () => ({ users: [], nextPageToken: '' }) })
    })
    await findBy(app, () => byText(app.root, 'h1', 'Người dùng'))

    codes = []
    TestBed.inject(QueryClient).invalidate(AuthService)
    await findBy(app, () => {
      expect(app.root.querySelector('[data-testid="permission-denied"]')).not.toBeNull()
    })
    expect(TestBed.inject(Router).url).toBe('/admin/users')
    expect(allByText(app.root, 'a', 'Người dùng')).toHaveLength(0)
  })

  it('shows the error with a retry when the user cannot be loaded, and opens the page after the retry', async () => {
    let fail = true
    const app = await renderApp('/admin/users', (router) => {
      router.service(AuthService, {
        getCurrentUser: () => {
          if (fail) throw new ConnectError('broken', Code.Internal)
          return currentUser([P.usersRead])
        },
      })
      router.service(UserService, { listUsers: () => ({ users: [], nextPageToken: '' }) })
    })
    const retry = await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    fail = false
    await click(app, retry)
    await findBy(app, () => byText(app.root, 'h1', 'Người dùng'))
    expect(app.root.querySelector('[data-testid="permission-denied"]')).toBeNull()
  })

  it('opens a POS page after a successful retry of the user, without another navigation', async () => {
    let fail = true
    const app = await renderApp('/pos', (router) => {
      router.service(AuthService, {
        getCurrentUser: () => {
          if (fail) throw new ConnectError('broken', Code.Internal)
          return currentUser([P.ordersRead, P.branchesRead])
        },
      })
      router.service(BranchService, { listBranches: () => ({ branches: [] }) })
    })
    const retry = await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    fail = false
    await click(app, retry)
    await findBy(app, () => {
      expect(hasText(app.root, 'Không có chi nhánh để bán hàng, pha chế hoặc xem đơn')).toBe(true)
    })
    expect(app.root.querySelector('[data-testid="permission-denied"]')).toBeNull()
  })

  it('shows no error state, only the loading state, once the session has ended', async () => {
    const app = await renderApp('/admin/users', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.usersRead]) })
      router.service(UserService, { listUsers: () => ({ users: [], nextPageToken: '' }) })
    })
    await findBy(app, () => byText(app.root, 'h1', 'Người dùng'))
    TestBed.inject(QueryClient).clear()
    await app.stable()
    expect(app.root.querySelector('vs-error-state')).toBeNull()
    expect(app.root.querySelector('vs-loading-state')).not.toBeNull()
  })

  it('does not navigate again when a reload of the user returns the same permissions', async () => {
    // Creating a role invalidates AuthService and then opens the new role. Navigating again to the current address
    // at that moment cancelled the page's own navigation (the role editor stayed on /admin/roles/new).
    let loads = 0
    const app = await renderApp('/admin/users', (router) => {
      router.service(AuthService, {
        getCurrentUser: () => {
          loads++
          return currentUser([P.usersRead])
        },
      })
      router.service(UserService, { listUsers: () => ({ users: [], nextPageToken: '' }) })
    })
    await findBy(app, () => byText(app.root, 'h1', 'Người dùng'))
    const router = TestBed.inject(Router)
    const navigations = vi.spyOn(router, 'navigateByUrl')
    const before = loads
    TestBed.inject(QueryClient).invalidate(AuthService)
    await findBy(app, () => {
      expect(loads).toBe(before + 1)
    })
    await app.stable()
    expect(navigations).not.toHaveBeenCalled()
  })

  it('asks for no session on an address that is no staff page', async () => {
    let calls = 0
    const app = await renderApp('/no-such-page', (router) => {
      router.service(AuthService, {
        getCurrentUser: () => {
          calls++
          return currentUser([])
        },
      })
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Không tìm thấy trang')).toBe(true)
    })
    expect(calls).toBe(0)
  })
})

describe('system ping', () => {
  it('uses the generated method and shows the server version', async () => {
    const app = await appWith('/dashboard', [])
    await findBy(app, () => {
      expect(hasText(app.root, 'Đã kết nối · phiên bản 0.1.0')).toBe(true)
    })
  })
})

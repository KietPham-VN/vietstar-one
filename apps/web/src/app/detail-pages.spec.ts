import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { beforeAll, describe, expect, it } from 'vitest'
import { menuFixture, menuLists, Q1, renderStaff } from '../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  openHeld,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  type RenderedApp,
  waiting,
} from '../testing/render-app'
import { P } from './core/identity/permissions'

// What every page below a list has in common: the way back, first on the page and to the list as it was left, and its
// title and that way back from the first moment, while the record loads and when it does not come. The breadcrumb ends with
// the record's name.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const USER = { id: 'u-2', username: 'thu.kho', displayName: 'Nguyễn Thị Thủ Kho', version: 1n }
const ROLE = { id: 'r-1', name: 'Ca trưởng', description: 'Mở ca.', permissionCodes: [], version: 1n }
const PRODUCT = { id: 'p-1', slug: 'ek43', name: 'Máy xay EK43', version: 1n }

const RECIPE = { id: 'x-1', version: 1, lines: [{ ingredientId: 'g', ingredientName: 'Sữa' }] }
const CATALOG = [{ code: P.usersRead, resource: 'identity.users', action: 'read' }]

/** Every record a detail page opens, each answered once `first` lets it through. */
function records(router: ConnectRouter, first: () => Promise<void> = () => Promise.resolve()) {
  const after =
    <T>(answer: () => T) =>
    async () => {
      await first()
      return answer()
    }
  router.service(UserService, { listUsers: () => ({ users: [USER] }), getUser: after(() => ({ user: USER })) })
  router.service(RoleService, { listRoles: () => ({ roles: [ROLE] }), getRole: after(() => ({ role: ROLE })) })
  router.service(PermissionService, { listPermissions: () => ({ permissions: CATALOG }) })
  router.service(ProductService, { listProducts: () => ({ products: [PRODUCT] }), getProduct: after(() => ({ product: PRODUCT })) })
  router.service(MenuService, { getMenu: after(menuFixture), getBranchMenu: () => ({}), listBranchMenuItems: () => ({}), ...menuLists() })
  router.service(RecipeService, { getRecipeHistory: () => ({ effective: RECIPE, versions: [RECIPE] }), getRecipe: () => ({}) })
  router.service(BranchService, { listBranches: after(() => ({ branches: [Q1] })) })
}
const open = (path: string, first?: () => Promise<void>) =>
  renderStaff(path, { global: Object.values(P) }, (router) => {
    records(router, first)
  })

const backLinks = (app: RenderedApp) => [...app.root.querySelectorAll('main vs-back-link a')]
const backLink = (app: RenderedApp) => findBy(app, () => byText(app.root, 'main vs-back-link a', /^Quay lại /))
const go = async (app: RenderedApp, url: string) => {
  await TestBed.inject(Router).navigateByUrl(url)
  await app.stable()
}

describe('the way back', () => {
  it.each([
    ['/admin/users/u-2', '/admin/users', 'Người dùng'],
    ['/admin/users/new', '/admin/users', 'Người dùng'],
    ['/admin/roles/r-1', '/admin/roles', 'Vai trò & phân quyền'],
    ['/admin/roles/new', '/admin/roles', 'Vai trò & phân quyền'],
    ['/admin/products/p-1', '/admin/products', 'Sản phẩm'],
    ['/admin/products/new', '/admin/products', 'Sản phẩm'],
    ['/operations/branches/Q1', '/operations/branches', 'Chi nhánh'],
    ['/operations/branches/new', '/operations/branches', 'Chi nhánh'],
    ['/operations/branches/Q1/menu', '/operations/branches/Q1', 'Chi nhánh Q1'],
    ['/operations/menu/items/i-1', '/operations/menu', 'Thực đơn'],
    ['/operations/menu/items/new', '/operations/menu', 'Thực đơn'],
    ['/operations/menu/modifier-groups/g-1', '/operations/menu', 'Thực đơn'],
    ['/operations/menu/modifier-groups/new', '/operations/menu', 'Thực đơn'],
    ['/operations/recipes/v-1', '/operations/recipes', 'Công thức'],
    ['/operations/recipes/modifiers/m-1', '/operations/recipes', 'Công thức'],
  ])('is first on %s, and opened directly it leads to %s', async (path, parent, label) => {
    const app = await open(path)
    const link = await backLink(app)
    expect(link.getAttribute('href')).toBe(parent)
    expect(link.textContent.trim()).toBe(`Quay lại ${label}`)
    expect(backLinks(app)).toHaveLength(1)
    // The page's own first element, whatever the page: always the same place.
    expect(app.root.querySelector('main router-outlet + *')?.firstElementChild?.localName).toBe('vs-back-link')
  })

  it.each([
    ['/admin/users?q=kho&status=active&sort=-created_at', '/admin/users/u-2', '/admin/users/new'],
    ['/admin/roles?q=ca&sort=-name', '/admin/roles/r-1', '/admin/roles/new'],
    ['/admin/products?q=ek&status=draft&category=grinder', '/admin/products/p-1', '/admin/products/new'],
  ])('leads to %s as it was left', async (list, detail, create) => {
    const app = await open(list)
    const row = await findBy(app, () => {
      const [found] = app.root.querySelectorAll<HTMLElement>(`tbody a[href="${detail}"]`)
      if (!found) throw new Error('no row')
      return found
    })
    await click(app, row)
    expect((await backLink(app)).getAttribute('href')).toBe(list)
    // Another tab of the record, and the page of another record's kind in between, change nothing.
    await go(app, `${detail}?tab=photos`)
    await go(app, '/operations/branches/Q1')
    await go(app, detail)
    await click(app, await backLink(app))
    expect(TestBed.inject(Router).url).toBe(list)

    // Giving up a new record is a way back too.
    await go(app, create)
    expect((await findBy(app, () => byText(app.root, 'main a', 'Hủy'))).getAttribute('href')).toBe(list)
  })

  it('forgets the filters once the list was shown without them', async () => {
    const app = await open('/admin/roles?q=ca')
    await go(app, '/admin/roles#main')
    await go(app, '/admin/roles/r-1')
    expect((await backLink(app)).getAttribute('href')).toBe('/admin/roles')
  })

  it('stays inside the application whatever the address of the branch says', async () => {
    const app = await open('/operations/branches/%2F%2Fevil.example%3Fq%3D%281%29/menu')
    const href = (await backLink(app)).getAttribute('href') ?? ''
    expect(href).toBe('/operations/branches/%2F%2Fevil.example%3Fq%3D%281%29')
    expect(hasText(app.root, 'Không tìm thấy chi nhánh')).toBe(true)
  })
})

const title = (app: RenderedApp) => byText(app.root, 'main h1', /./).textContent.trim()
/** The column classes (`lg:grid-cols-[1fr_360px]`) of every grid under `root`. */
const gridsOf = (root: ParentNode) =>
  new Set(
    [...root.querySelectorAll('[class*="grid-cols-"]')].flatMap((grid) =>
      [...grid.classList].filter((name) => name.includes('grid-cols-')),
    ),
  )
/** How many columns the first row of every placeholder table has. */
const skeletonColumns = (root: ParentNode) =>
  [...root.querySelectorAll('vs-table-skeleton .h-table-header')].map((header) => header.childElementCount)

const DETAIL_PAGES = [
  { path: '/admin/users/u-2', waits: 'Chi tiết người dùng', shows: USER.displayName, crumb: USER.displayName, tables: 0 },
  { path: '/admin/roles/r-1', waits: 'Chi tiết vai trò', shows: ROLE.name, crumb: ROLE.name, tables: 1 },
  { path: '/admin/products/p-1', waits: 'Chi tiết sản phẩm', shows: PRODUCT.name, crumb: PRODUCT.name, tables: 0 },
  { path: '/operations/branches/Q1', waits: 'Chi tiết chi nhánh', shows: Q1.name, crumb: Q1.name, tables: 1 },
  {
    path: '/operations/branches/Q1/menu',
    waits: 'Thực đơn chi nhánh Q1',
    shows: 'Thực đơn chi nhánh Q1',
    crumb: 'Thực đơn chi nhánh',
    tables: 2,
  },
  { path: '/operations/menu/items/i-1', waits: 'Chi tiết món', shows: 'Cà phê sữa', crumb: 'Cà phê sữa', tables: 0 },
  { path: '/operations/menu/modifier-groups/g-1', waits: 'Chi tiết nhóm tùy chọn', shows: 'Topping', crumb: 'Topping', tables: 0 },
  {
    path: '/operations/recipes/v-1',
    waits: 'Công thức của cỡ món',
    shows: 'Công thức: Cà phê sữa · M',
    crumb: 'Cà phê sữa · M',
    tables: 1,
  },
  {
    path: '/operations/recipes/modifiers/m-1',
    waits: 'Công thức của tùy chọn',
    shows: 'Công thức tùy chọn: Topping · Trân châu',
    crumb: 'Topping · Trân châu',
    tables: 1,
  },
]

const crumbs = (app: RenderedApp) =>
  [...app.root.querySelectorAll('nav[aria-label="Đường dẫn"] li')].map((level) => level.textContent.replace('/', '').trim())

describe('the breadcrumb', () => {
  it('names the record while its page is open, and no longer', async () => {
    const app = await open('/admin/users/u-2')
    await findBy(app, () => {
      expect(crumbs(app)).toEqual(['Tổng quan', 'Người dùng', USER.displayName])
    })
    await go(app, '/admin/users/new')
    expect(crumbs(app)).toEqual(['Tổng quan', 'Người dùng', 'Thêm người dùng'])
    await go(app, '/operations/branches/Q1/menu')
    expect(crumbs(app)).toEqual(['Tổng quan', 'Chi nhánh', 'Chi nhánh Q1', 'Thực đơn chi nhánh'])
    expect(byText(app.root, 'nav a', 'Chi nhánh Q1').getAttribute('href')).toBe('/operations/branches/Q1')
  })

  it('leads back to the list as it was left', async () => {
    const app = await open('/admin/roles?q=ca')
    await go(app, '/admin/roles/r-1')
    expect(byText(app.root, 'nav[aria-label="Đường dẫn"] a', 'Vai trò & phân quyền').getAttribute('href')).toBe('/admin/roles?q=ca')
  })
})

describe('a detail page whose record is not there', () => {
  it.each(DETAIL_PAGES)(
    '$path has its title, the way back and its own shape while it loads',
    async ({ path, waits, shows, crumb, tables }) => {
      const held = gate()
      const app = await open('/dashboard', () => held.promise)
      await openHeld(app, path, waiting(app))
      expect(title(app)).toBe(waits)
      expect(backLinks(app)).toHaveLength(1)
      const frame = app.root.querySelector('main vs-loading-frame')
      if (!frame) throw new Error('no placeholders')
      expect(app.root.querySelector('main .vs-spinner')).toBeNull()
      const [grids, columns] = [gridsOf(frame), skeletonColumns(frame)]
      expect(columns).toHaveLength(tables)

      held.open()
      await findBy(app, () => {
        expect(title(app)).toBe(shows)
        expect(app.root.querySelector('main vs-loading-frame')).toBeNull()
      })
      expect(backLinks(app)).toHaveLength(1)
      expect(crumbs(app).at(-1)).toBe(crumb)
      // The same columns as the page that took its place.
      expect([...gridsOf(app.root)]).toEqual(expect.arrayContaining([...grids]))
      const headers = [...app.root.querySelectorAll('main thead tr:last-child')].map((row) => row.childElementCount)
      for (const count of columns) expect(headers).toContain(count)
    },
  )

  it.each(DETAIL_PAGES)('$path keeps its title and the way back when it cannot be loaded', async ({ path, waits }) => {
    const app = await open(path, () => Promise.reject(new ConnectError('broken', Code.Internal)))
    await findBy(app, () => byText(app.root, 'main button', 'Thử lại'))
    expect(title(app)).toBe(waits)
    expect(backLinks(app)).toHaveLength(1)
  })

  it('a new modifier group is an empty form at once, whatever the menu does', async () => {
    const app = await open('/operations/menu/modifier-groups/new', () => Promise.reject(new ConnectError('broken', Code.Internal)))
    expect(title(app)).toBe('Thêm nhóm tùy chọn')
    expect((fieldByLabel(app.root, /^Tên nhóm/) as HTMLInputElement).value).toBe('')
    expect(app.root.querySelector('main vs-error-state, main vs-loading-frame')).toBeNull()
  })
})

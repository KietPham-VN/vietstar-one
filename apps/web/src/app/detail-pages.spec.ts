import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import type { ConnectRouter } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { RecipeService } from '@vietstar/api-client/operations/recipes'
import { beforeAll, describe, expect, it } from 'vitest'
import { menuFixture, menuLists, renderStaff } from '../testing/operations-menu'
import { allByText, byText, click, findBy, preloadApp, PRELOAD_TIMEOUT_MS, type RenderedApp } from '../testing/render-app'
import { P } from './core/identity/permissions'

// What every page below a list has in common: the way back, first on the page and to the list as it was left.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const USER = { id: 'u-2', username: 'thu.kho', displayName: 'Nguyễn Thị Thủ Kho', version: 1n }
const ROLE = { id: 'r-1', name: 'Ca trưởng', description: 'Mở ca.', permissionCodes: [], version: 1n }
const PRODUCT = { id: 'p-1', slug: 'ek43', name: 'Máy xay EK43', version: 1n }

/** Every record a detail page opens. */
function records(router: ConnectRouter) {
  router.service(UserService, { listUsers: () => ({ users: [USER] }), getUser: () => ({ user: USER }) })
  router.service(RoleService, { listRoles: () => ({ roles: [ROLE] }), getRole: () => ({ role: ROLE }) })
  router.service(PermissionService, { listPermissions: () => ({ permissions: [] }) })
  router.service(ProductService, { listProducts: () => ({ products: [PRODUCT] }), getProduct: () => ({ product: PRODUCT }) })
  router.service(MenuService, { getMenu: () => ({ ...menuFixture() }), getBranchMenu: () => ({}), ...menuLists() })
  router.service(RecipeService, { getRecipeHistory: () => ({}), getRecipe: () => ({}) })
}
const open = (path: string) => renderStaff(path, { global: Object.values(P) }, records)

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
    expect(allByText(app.root, 'h1', /./)).toHaveLength(0)
  })
})

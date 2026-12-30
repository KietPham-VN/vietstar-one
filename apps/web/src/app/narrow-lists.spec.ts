import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import type { ConnectRouter } from '@connectrpc/connect'
import { ScopeKind } from '@vietstar/api-client/identity'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { IngredientKind, InventoryService } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { of } from 'rxjs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { BreakpointObserver } from '@angular/cdk/layout'
import { dialogNamed, renderStaff } from '../testing/operations-menu'
import { byText, click, findBy, preloadApp, PRELOAD_TIMEOUT_MS, type RenderedApp, texts } from '../testing/render-app'
import { P } from './core/identity/permissions'

// Lists whose rows have a main action are cards below 768 px, where a table would hide the action: with the same data
// and actions of the same names.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  vi.spyOn(BreakpointObserver.prototype, 'observe').mockReturnValue(of({ matches: true, breakpoints: {} }))
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** An hour of the device's own day, as the lists show it. */
const at = (hour: number) => timestampFromDate(new Date(2026, 11, 20, hour))

/** The cards of the list `name`; the table of that name is not there. */
async function cardsOf(app: RenderedApp, name: string): Promise<HTMLElement[]> {
  const list = await findBy(app, () => {
    const found = app.root.querySelector(`ul[aria-label="${name}"]`)
    if (!found) throw new Error(`no list "${name}"`)
    return found
  })
  expect([...app.root.querySelectorAll('caption')].map((caption) => caption.textContent.trim())).not.toContain(name)
  return [...list.children] as HTMLElement[]
}

describe('ingredients on a phone', () => {
  const list = (ingredients: object[]) => (router: ConnectRouter) => {
    router.service(InventoryService, { listIngredients: () => ({ ingredients }) })
  }
  const SUGAR = {
    id: 'g-1',
    name: 'Đường',
    baseUnit: BaseUnit.GRAM,
    kind: IngredientKind.RAW,
    active: true,
    version: 3n,
    packUnits: [{ id: 'p-1', name: 'Bao', factor: { milli: 50_000_000n }, active: true }],
  }

  it('are cards with everything the row says and does', async () => {
    const app = await renderStaff('/operations/ingredients', { global: [P.ingredientsRead, P.ingredientsManage] }, list([SUGAR]))
    const [card, ...others] = await cardsOf(app, 'Nguyên liệu')
    if (!card) throw new Error('no card')
    expect(others).toEqual([])
    expect(card.textContent.replace(/\s+/g, ' ')).toMatch(/Đường.*Đang dùng.*Nguyên liệu thô · g.*Bao = 50\.000 g/)
    expect(texts(card, 'button')).toEqual(['Sửa', 'Đơn vị đóng gói', 'Ngừng dùng'])
    await click(app, byText(card, 'button', /^Sửa/))
    await dialogNamed(app, 'Sửa nguyên liệu')
  })

  it('have no action for who may only read them', async () => {
    const reading = await renderStaff('/operations/ingredients', { global: [P.ingredientsRead] }, list([SUGAR]))
    const [card] = await cardsOf(reading, 'Nguyên liệu')
    expect(card?.querySelectorAll('button')).toHaveLength(0)
  })

  it('say when there are none', async () => {
    const empty = await renderStaff('/operations/ingredients', { global: [P.ingredientsRead] }, list([]))
    const [message] = await cardsOf(empty, 'Nguyên liệu')
    expect(message?.textContent).toContain('Chưa có nguyên liệu nào')
  })
})

describe('sessions on a phone', () => {
  const list = (sessions: object[]) => (router: ConnectRouter) => {
    router.service(SessionService, { listSessions: () => ({ sessions }) })
  }

  it('are cards that can be ended', async () => {
    const session = {
      id: 's-1',
      kind: SessionKind.BROWSER,
      createdAt: at(1),
      lastSeenAt: at(2),
      idleExpiresAt: at(3),
      absoluteExpiresAt: at(4),
    }
    const app = await renderStaff('/sessions', {}, list([session]))
    const [card] = await cardsOf(app, 'Phiên đăng nhập')
    if (!card) throw new Error('no card')
    expect(texts(card, 'dt')).toEqual(['Bắt đầu', 'Hoạt động gần nhất', 'Hết hạn nếu không hoạt động', 'Tự đăng xuất muộn nhất'])
    expect(texts(card, 'dd')).toEqual(['20/12/2026 01:00', '20/12/2026 02:00', '20/12/2026 03:00', '20/12/2026 04:00'])
    await click(app, byText(card, 'button', 'Thu hồi'))
    await dialogNamed(app, 'Thu hồi phiên đăng nhập?', 'alertdialog')
  })

  it('say when there are none', async () => {
    const app = await renderStaff('/sessions', {}, list([]))
    const [message] = await cardsOf(app, 'Phiên đăng nhập')
    expect(message?.textContent).toContain('Không có phiên đăng nhập nào đang hoạt động.')
  })
})

describe('what a user was given on a phone', () => {
  const GLOBAL = { kind: ScopeKind.GLOBAL }
  const backend = (given: boolean) => (router: ConnectRouter) => {
    router.service(UserService, { getUser: () => ({ user: { id: 'u-2', username: 'thu.kho', displayName: 'Thủ kho', version: 1n } }) })
    router.service(RoleService, {
      listRoles: () => ({ roles: [] }),
      listRoleAssignments: () => ({
        assignments: given ? [{ id: 'a-1', roleId: 'r-1', roleName: 'Thu ngân', scope: GLOBAL, grantedAt: at(1), expiresAt: at(5) }] : [],
      }),
    })
    router.service(PermissionService, {
      listPermissions: () => ({ permissions: [] }),
      listPermissionGrants: () => ({ grants: given ? [{ id: 'g-1', code: P.stockRead, scope: GLOBAL, grantedAt: at(2) }] : [] }),
    })
  }
  const PATH = '/admin/users/u-2?tab=access'
  const STAFF = [P.usersRead, P.rolesRead, P.rolesAssign, P.permissionsRead, P.permissionsGrant, P.permissionsRevoke]

  it('is cards that can be taken back', async () => {
    const app = await renderStaff(PATH, { global: STAFF }, backend(true))
    const [role] = await cardsOf(app, 'Vai trò được gán')
    const [grant] = await cardsOf(app, 'Quyền cấp trực tiếp')
    if (!role || !grant) throw new Error('no card')
    expect(byText(role, 'a', 'Thu ngân').getAttribute('href')).toBe('/admin/roles/r-1')
    expect(texts(role, 'dd')).toEqual(['Toàn hệ thống', '20/12/2026 01:00', '20/12/2026 05:00'])
    expect(texts(grant, 'dd')).toEqual(['Toàn hệ thống', '20/12/2026 02:00', 'Không giới hạn'])
    await click(app, byText(role, 'button', 'Gỡ'))
    await dialogNamed(app, 'Gỡ vai trò?', 'alertdialog')
    await click(app, byText(document, '[role="alertdialog"] button', 'Hủy'))
    await click(app, byText(grant, 'button', 'Thu hồi'))
    await dialogNamed(app, 'Thu hồi quyền?', 'alertdialog')
  })

  it('has nothing to take back without the permission to', async () => {
    const reading = await renderStaff(PATH, { global: [P.usersRead, P.rolesRead, P.permissionsRead] }, backend(true))
    const [role] = await cardsOf(reading, 'Vai trò được gán')
    const [grant] = await cardsOf(reading, 'Quyền cấp trực tiếp')
    expect([role, grant].map((card) => card?.querySelectorAll('button').length)).toEqual([0, 0])
  })

  it('says when there is nothing', async () => {
    const empty = await renderStaff(PATH, { global: STAFF }, backend(false))
    expect((await cardsOf(empty, 'Vai trò được gán'))[0]?.textContent).toContain('Người dùng chưa được gán vai trò nào.')
    expect((await cardsOf(empty, 'Quyền cấp trực tiếp'))[0]?.textContent).toContain('Không có quyền nào được cấp trực tiếp.')
  })
})

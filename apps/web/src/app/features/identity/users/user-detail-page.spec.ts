import { create } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { ScopeKind, UserSchema, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  alertDialog,
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  renderApp,
  tableByCaption,
  type,
  typeDay,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  type RenderedApp,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// Ported from 213da57:apps/web/src/features/identity/users/detail/user-detail-page.test.tsx:
// profile save, status and session actions, and role assignment removal.

const STAFF = [
  P.usersRead,
  P.usersUpdate,
  P.usersDisable,
  P.sessionsRevoke,
  P.rolesRead,
  P.rolesAssign,
  P.permissionsRead,
  P.permissionsGrant,
  P.permissionsRevoke,
  P.branchesRead,
]
const GLOBAL = { kind: ScopeKind.GLOBAL }

async function backend(path = '/admin/users/u-2') {
  let user = create(UserSchema, {
    id: 'u-2',
    username: 'thu.kho',
    email: 'thu.kho@example.test',
    displayName: 'Thủ kho',
    status: UserStatus.ACTIVE,
    version: 4n,
  })
  let assignments = [{ id: 'a-1', userId: 'u-2', roleId: 'r-1', roleName: 'Kho', scope: GLOBAL }]
  const sent: Record<'update' | 'disable' | 'enable' | 'revoke' | 'remove' | 'assign' | 'grant', unknown[]> = {
    update: [],
    disable: [],
    enable: [],
    revoke: [],
    remove: [],
    assign: [],
    grant: [],
  }
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(STAFF) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(UserService, {
      getUser: () => ({ user }),
      updateUser: (req) => {
        sent.update.push(req)
        user = { ...user, email: req.email, displayName: req.displayName, version: user.version + 1n }
        return { user }
      },
      disableUser: (req) => {
        sent.disable.push(req)
        user = { ...user, status: UserStatus.DISABLED, version: user.version + 1n }
        return { user }
      },
      enableUser: (req) => {
        sent.enable.push(req)
        user = { ...user, status: UserStatus.ACTIVE, version: user.version + 1n }
        return { user }
      },
    })
    router.service(SessionService, {
      revokeUserSessions: (req) => {
        sent.revoke.push(req)
        return { revokedSessions: 3n }
      },
    })
    router.service(RoleService, {
      listRoles: () => ({
        roles: [
          { id: 'r-2', name: 'Thu ngân', description: 'Tạo đơn tại quầy. Gán theo chi nhánh.', permissionCodes: [P.ordersCreate] },
          { id: 'r-3', name: 'Biên tập viên', description: 'Sửa sản phẩm.', permissionCodes: [P.productsRead] },
        ],
      }),
      listRoleAssignments: () => ({ assignments }),
      assignRole: (req) => {
        sent.assign.push(req)
        return {}
      },
      removeRoleAssignment: (req) => {
        sent.remove.push(req)
        assignments = assignments.filter((a) => a.id !== req.assignmentId)
        return {}
      },
    })
    router.service(PermissionService, {
      listPermissions: () => ({ permissions: [{ code: P.productsRead }, { code: P.ordersCreate }] }),
      listPermissionGrants: () => ({ grants: [] }),
      grantPermission: (req) => {
        sent.grant.push(req)
        return {}
      },
      getEffectivePermissions: () => ({ permissions: [{ code: 'catalog.products.read', scope: GLOBAL }] }),
    })
    router.service(BranchService, { listBranches: () => ({ branches: [{ id: 'b-1', code: 'Q1', name: 'Quận 1', active: true }] }) })
  })
  return { app, sent }
}

/** A select once it can be used and offers something. */
function usableSelect(id: string): HTMLSelectElement {
  const found = document.getElementById(id)
  if (!(found instanceof HTMLSelectElement) || found.disabled || found.options.length < 2) throw new Error(`${id} is not ready`)
  return found
}

/** Chooses an option; a browser fires both events. */
async function choose(app: RenderedApp, id: string, value: string): Promise<void> {
  const select = usableSelect(id)
  select.value = value
  select.dispatchEvent(new Event('input', { bubbles: true }))
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

const shown = (id: string) => document.getElementById(id)?.textContent

describe('user detail page (characterization)', () => {
  it('saves the profile trimmed and lowercased with the expected version', async () => {
    const { app, sent } = await backend()
    const email = await findBy(app, () => fieldByLabel(app.root, /^Email/))
    await type(app, email, '  Thu.Kho@Example.TEST ')
    await type(app, fieldByLabel(app.root, /^Tên hiển thị/), ' Thủ kho chính ')
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu thay đổi.')).toBe(true)
    })
    expect(sent.update).toEqual([
      expect.objectContaining({ userId: 'u-2', expectedVersion: 4n, email: 'thu.kho@example.test', displayName: 'Thủ kho chính' }),
    ])
  })

  it('disables and re-enables the account after confirmation, each with the current version', async () => {
    const { app, sent } = await backend()
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Vô hiệu hóa')))
    let dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'Vô hiệu hóa tài khoản?')).toBe(true)
    await click(app, byText(dialog, 'button', 'Vô hiệu hóa'))
    await findBy(app, () => {
      expect(sent.disable).toEqual([expect.objectContaining({ userId: 'u-2', expectedVersion: 4n })])
    })

    await click(app, await findBy(app, () => byText(app.root, 'button', 'Kích hoạt lại')))
    dialog = await findBy(app, alertDialog)
    await click(app, byText(dialog, 'button', 'Kích hoạt lại'))
    await findBy(app, () => {
      expect(sent.enable).toEqual([expect.objectContaining({ userId: 'u-2', expectedVersion: 5n })])
    })
  })

  it('revokes every session of the user and reports how many', async () => {
    const { app, sent } = await backend()
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Đăng xuất mọi phiên của người dùng')))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'Thu hồi mọi phiên đăng nhập?')).toBe(true)
    const confirm = [...dialog.querySelectorAll<HTMLElement>('button')].at(-1)
    if (!confirm) throw new Error('no confirm button')
    await click(app, confirm)
    await findBy(app, () => {
      expect(sent.revoke).toEqual([expect.objectContaining({ userId: 'u-2' })])
      expect(hasText(document.body, 'Đã thu hồi 3 phiên đăng nhập.')).toBe(true)
    })
  })

  it('removes a role assignment from the access tab after confirmation', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    const table = await findBy(app, () => {
      const found = tableByCaption(app.root, 'Vai trò được gán')
      expect(hasText(found, 'Kho')).toBe(true)
      return found
    })
    await click(app, byText(table, 'button', 'Gỡ'))
    const dialog = await findBy(app, alertDialog)
    await click(app, byText(dialog, 'button', 'Gỡ'))
    await findBy(app, () => {
      expect(sent.remove).toEqual([expect.objectContaining({ assignmentId: 'a-1' })])
      expect(hasText(app.root, 'Người dùng chưa được gán vai trò nào.')).toBe(true)
    })
  })

  it('asks for the scope of a role that can be assigned at a branch, and describes the role', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    const role = await findBy(app, () => usableSelect('assign-role'))
    const scope = usableSelect('assign-scope')
    expect(scope.selectedOptions[0]?.textContent).toBe('Chọn phạm vi')
    const submitButton = byText(app.root, 'button', 'Gán vai trò')
    await click(app, submitButton)
    expect([shown('assign-role-error'), shown('assign-scope-error')]).toEqual(['Vui lòng nhập trường này.', 'Vui lòng nhập trường này.'])

    await choose(app, 'assign-role', 'r-2')
    expect(shown('assign-role-error')).toBeUndefined()
    expect(shown('assign-role-hint')).toBe('Tạo đơn tại quầy. Gán theo chi nhánh.')
    expect(role.getAttribute('aria-describedby')).toBe('assign-role-hint')
    expect([scope.value, scope.getAttribute('aria-invalid'), scope.getAttribute('aria-required')]).toEqual(['', 'true', 'true'])
    await click(app, submitButton)
    expect(sent.assign).toEqual([])

    await choose(app, 'assign-scope', 'branch')
    await click(app, submitButton)
    expect(shown('assign-branch-error')).toBe('Vui lòng nhập trường này.')
    expect(sent.assign).toEqual([])
    await findBy(app, () => usableSelect('assign-branch'))
    await choose(app, 'assign-branch', 'b-1')
    await click(app, submitButton)
    await findBy(app, () => {
      expect(sent.assign).toMatchObject([{ userId: 'u-2', roleId: 'r-2', scope: { kind: ScopeKind.BRANCH, resourceId: 'b-1' } }])
      expect([role.value, scope.value]).toEqual(['', ''])
    })
    expect(role.getAttribute('aria-invalid')).toBe('false')
  })

  it('takes an expiry as dd/mm/yyyy and 24 hours, complete and to come', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    await findBy(app, () => usableSelect('assign-role'))
    const day = document.getElementById('assign-expires') as HTMLInputElement
    const time = document.getElementById('assign-expires-time') as HTMLInputElement
    expect([day, time].map((field) => field.labels?.[0]?.textContent.trim())).toEqual(['Hết hạn (không bắt buộc)', 'Giờ hết hạn'])
    const assign = () => click(app, byText(app.root, 'button', 'Gán vai trò'))
    const enter = async (field: HTMLInputElement, value: string) => {
      await typeDay(app, field, value)
      field.blur()
      await app.stable()
    }
    await choose(app, 'assign-role', 'r-3')

    await enter(day, '24/12/2019')
    await assign()
    expect(shown('assign-expires-error')).toContain('Nhập đủ ngày và giờ')
    expect(day.getAttribute('aria-invalid')).toBe('true')
    await enter(time, '1730')
    expect(shown('assign-expires-error')).toBe('Thời điểm hết hạn phải ở tương lai.')
    const year = new Date().getFullYear()
    await enter(day, `24/12/${year + 9}`)
    expect(shown('assign-expires-error')).toContain('5 năm')
    expect(sent.assign).toEqual([])

    await enter(day, `5/2/${year + 2}`)
    expect([day.value, time.value]).toEqual([`05/02/${year + 2}`, '17:30'])
    await assign()
    await findBy(app, () => {
      expect(sent.assign).toMatchObject([{ roleId: 'r-3', expiresAt: timestampFromDate(new Date(year + 2, 1, 5, 17, 30)) }])
      expect([day.value, time.value]).toEqual(['', ''])
    })
  })

  it('assigns a branch role everywhere only when that is chosen for this role', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    await findBy(app, () => usableSelect('assign-role'))
    const scope = usableSelect('assign-scope')
    // A role for the whole company needs no choice; the next role does not take that scope over.
    await choose(app, 'assign-role', 'r-3')
    expect([scope.value, shown('assign-scope-hint')]).toEqual(['global', 'Vai trò hoặc quyền này chỉ cấp được toàn hệ thống.'])
    await choose(app, 'assign-role', 'r-2')
    expect(scope.value).toBe('')
    await choose(app, 'assign-scope', 'global')
    expect(shown('assign-scope-hint')).toBe('Áp dụng tại mọi chi nhánh, kể cả chi nhánh thêm sau.')
    await click(app, byText(app.root, 'button', 'Gán vai trò'))
    await findBy(app, () => {
      expect(sent.assign).toMatchObject([{ userId: 'u-2', roleId: 'r-2', scope: GLOBAL }])
    })
  })

  it('keeps a branch chosen before the role, unless the role is for the whole company', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    await findBy(app, () => usableSelect('assign-role'))
    await choose(app, 'assign-scope', 'branch')
    await findBy(app, () => usableSelect('assign-branch'))
    await choose(app, 'assign-branch', 'b-1')
    await choose(app, 'assign-role', 'r-2')
    expect([usableSelect('assign-scope').value, usableSelect('assign-branch').value]).toEqual(['branch', 'b-1'])
    await choose(app, 'assign-role', 'r-3')
    expect([usableSelect('assign-scope').value, document.getElementById('assign-branch')]).toEqual(['global', null])
    await click(app, byText(app.root, 'button', 'Gán vai trò'))
    await findBy(app, () => {
      expect(sent.assign).toMatchObject([{ roleId: 'r-3', scope: GLOBAL }])
    })
  })

  it('asks for the scope of a direct permission by the same rule', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    await findBy(app, () => usableSelect('grant-code'))
    const scope = usableSelect('grant-scope')
    const submitButton = byText(app.root, 'button', 'Cấp quyền')
    await choose(app, 'grant-code', P.ordersCreate)
    await click(app, submitButton)
    expect([scope.value, shown('grant-scope-error')]).toEqual(['', 'Vui lòng nhập trường này.'])
    expect(sent.grant).toEqual([])
    await choose(app, 'grant-code', P.productsRead)
    expect(scope.value).toBe('global')
    await click(app, submitButton)
    await findBy(app, () => {
      expect(sent.grant).toMatchObject([{ userId: 'u-2', code: P.productsRead, scope: GLOBAL }])
    })
  })

  it('shows effective permissions on the effective tab', async () => {
    const { app } = await backend('/admin/users/u-2?tab=effective')
    await findBy(app, () => {
      expect(hasText(tableByCaption(app.root, 'Quyền hiệu lực'), 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ')).toBe(true)
    })
  })
})

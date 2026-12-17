import { create } from '@bufbuild/protobuf'
import { ScopeKind, UserSchema, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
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
  preloadApp,
  PRELOAD_TIMEOUT_MS,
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
  const sent: Record<'update' | 'disable' | 'enable' | 'revoke' | 'remove' | 'assign', unknown[]> = {
    update: [],
    disable: [],
    enable: [],
    revoke: [],
    remove: [],
    assign: [],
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
      listRoles: () => ({ roles: [{ id: 'r-2', name: 'Bán hàng' }] }),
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
      listPermissions: () => ({ permissions: [{ code: 'catalog.products.read', description: '' }] }),
      listPermissionGrants: () => ({ grants: [] }),
      getEffectivePermissions: () => ({ permissions: [{ code: 'catalog.products.read', scope: GLOBAL }] }),
    })
  })
  return { app, sent }
}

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

  it('assigns a role in the system-wide scope once one is chosen, then empties the form', async () => {
    const { app, sent } = await backend('/admin/users/u-2?tab=access')
    const select = await findBy(app, () => {
      const found = fieldByLabel(app.root, /^Vai trò$/)
      if (!(found instanceof HTMLSelectElement) || found.disabled || found.options.length < 2) throw new Error('roles not loaded')
      return found
    })
    const submitButton = byText(app.root, 'button', 'Gán vai trò')
    await click(app, submitButton)
    expect(select.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById('assign-role-error')?.textContent).toBe('Vui lòng nhập trường này.')
    expect(sent.assign).toEqual([])

    // A browser fires both when an option is chosen.
    select.value = 'r-2'
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await app.stable()
    expect(document.getElementById('assign-role-error')).toBeNull()
    await click(app, submitButton)
    await findBy(app, () => {
      expect(sent.assign).toMatchObject([{ userId: 'u-2', roleId: 'r-2', scope: GLOBAL }])
      expect(select.value).toBe('')
    })
    expect(select.getAttribute('aria-invalid')).toBe('false')
  })

  it('shows effective permissions on the effective tab', async () => {
    const { app } = await backend('/admin/users/u-2?tab=effective')
    await findBy(app, () => {
      expect(hasText(tableByCaption(app.root, 'Quyền hiệu lực'), 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ')).toBe(true)
    })
  })
})

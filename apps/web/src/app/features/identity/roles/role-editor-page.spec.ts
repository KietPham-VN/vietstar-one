import { create } from '@bufbuild/protobuf'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { type Role, RoleSchema, RoleService } from '@vietstar/api-client/identity/roles'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  alertDialog,
  allByText,
  byText,
  checkboxNamed,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  renderApp,
  type,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// Ported from 213da57:apps/web/src/features/identity/roles/role-editor-page.test.tsx:
// the requests the role editor sends and what it shows for system and custom roles.

const CATALOG = [
  { code: 'catalog.products.read', description: 'Xem sản phẩm' },
  { code: 'catalog.products.update', description: 'Sửa sản phẩm' },
  { code: 'catalog.products.publish', description: 'Đăng sản phẩm' },
  { code: 'identity.users.read', description: 'Xem người dùng' },
]

const ALL = [P.rolesRead, P.rolesCreate, P.rolesUpdate, P.rolesDelete, P.permissionsRead]

function role(id: string, name: string, system: boolean, permissionCodes: string[] = []): Role {
  return create(RoleSchema, { id, name, description: '', system, permissionCodes, version: 3n })
}

async function backend(path: string, initial: Role[] = []) {
  const roles = new Map(initial.map((r) => [r.id, r]))
  const sent: Record<'create' | 'update' | 'remove', unknown[]> = { create: [], update: [], remove: [] }
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(ALL) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(PermissionService, { listPermissions: () => ({ permissions: CATALOG }) })
    router.service(RoleService, {
      listRoles: () => ({ roles: [...roles.values()] }),
      getRole: (req) => ({ role: roles.get(req.roleId) }),
      createRole: (req) => {
        sent.create.push(req)
        const created = role('r-new', req.name, false, req.permissionCodes)
        roles.set(created.id, created)
        return { role: created }
      },
      updateRole: (req) => {
        sent.update.push(req)
        const current = roles.get(req.roleId)
        if (!current) throw new Error('unknown role')
        const next = {
          ...current,
          name: req.name,
          description: req.description,
          permissionCodes: req.permissionCodes,
          version: current.version + 1n,
        }
        roles.set(req.roleId, next)
        return { role: next }
      },
      deleteRole: (req) => {
        sent.remove.push(req)
        roles.delete(req.roleId)
        return {}
      },
    })
  })
  return { app, sent }
}

describe('role editor (characterization)', () => {
  it('creates a role with trimmed details, sorted permissions and an idempotency key', async () => {
    const { app, sent } = await backend('/admin/roles/new')
    await findBy(app, () => checkboxNamed(app.root, 'Sửa thông tin sản phẩm'))
    await type(app, fieldByLabel(app.root, /^Tên/), '  Biên tập viên  ')
    await click(app, checkboxNamed(app.root, 'Xem tài khoản người dùng'))
    await click(app, checkboxNamed(app.root, 'Sửa thông tin sản phẩm'))
    expect(hasText(app.root, 'Đã chọn 2/4 quyền')).toBe(true)

    await click(app, byText(app.root, 'button', 'Tạo vai trò'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã tạo vai trò.')).toBe(true)
    })
    expect(sent.create).toHaveLength(1)
    expect(sent.create[0]).toMatchObject({
      name: 'Biên tập viên',
      description: '',
      permissionCodes: ['catalog.products.update', 'identity.users.read'],
    })
    expect((sent.create[0] as { idempotencyKey: string }).idempotencyKey).not.toBe('')
    // Lands on the new role's page.
    await findBy(app, () => byText(app.root, 'h1', 'Biên tập viên'))
  })

  it('selects a whole permission group at once', async () => {
    const { app } = await backend('/admin/roles/new')
    await findBy(app, () => checkboxNamed(app.root, 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ'))
    const row = byText(app.root, 'p', 'Sản phẩm (website)').closest('tr')
    if (!row) throw new Error('no catalog.products row')
    await click(app, checkboxNamed(row, /^Chọn tất cả quyền của nhóm /))
    expect(checkboxNamed(app.root, 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ').checked).toBe(true)
    expect(checkboxNamed(app.root, 'Sửa thông tin sản phẩm').checked).toBe(true)
    expect(checkboxNamed(app.root, 'Xem tài khoản người dùng').checked).toBe(false)
  })

  it("lists a group's other actions by name and marks a missing action as unavailable", async () => {
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const publish = await findBy(app, () => checkboxNamed(app.root, /^Hiển thị \/ ngừng hiển thị: Đăng và gỡ sản phẩm khỏi website$/))
    const missing = checkboxNamed(app.root, 'Nhóm Sản phẩm (website) không có quyền Xóa')
    expect([missing.disabled, missing.checked]).toEqual([true, false])
    await click(app, publish)
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(sent.update).toEqual([expect.objectContaining({ permissionCodes: ['catalog.products.publish', 'catalog.products.read'] })])
    })
  })

  it('saves a custom role with its expected version', async () => {
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const description = await findBy(app, () => fieldByLabel(app.root, 'Mô tả'))
    await type(app, description, 'Quản lý kho')
    await click(app, await findBy(app, () => checkboxNamed(app.root, 'Sửa thông tin sản phẩm')))
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã lưu vai trò.')).toBe(true)
    })
    expect(sent.update).toEqual([
      expect.objectContaining({
        roleId: 'r-1',
        expectedVersion: 3n,
        name: 'Kho',
        description: 'Quản lý kho',
        permissionCodes: ['catalog.products.read', 'catalog.products.update'],
      }),
    ])
  })

  it('shows system roles read-only, without save or delete', async () => {
    const { app } = await backend('/admin/roles/r-sys', [role('r-sys', 'Quản trị hệ thống', true, ['identity.users.read'])])
    await findBy(app, () => {
      expect(hasText(app.root, 'Đây là vai trò hệ thống do máy chủ quản lý, không thể chỉnh sửa hoặc xóa.')).toBe(true)
    })
    expect(fieldByLabel(app.root, /^Tên/).hasAttribute('readonly')).toBe(true)
    expect((await findBy(app, () => checkboxNamed(app.root, 'Xem tài khoản người dùng'))).disabled).toBe(true)
    expect(allByText(app.root, 'button', 'Lưu')).toHaveLength(0)
    expect(allByText(app.root, 'button', 'Xóa')).toHaveLength(0)
  })

  it('deletes a custom role after confirmation with its version', async () => {
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false)])
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Xóa')))
    const dialog = await findBy(app, alertDialog)
    expect(hasText(dialog, 'Xóa vai trò?')).toBe(true)
    await click(app, byText(dialog, 'button', 'Xóa'))
    await findBy(app, () => {
      expect(sent.remove).toEqual([expect.objectContaining({ roleId: 'r-1', expectedVersion: 3n })])
    })
    await findBy(app, () => byText(app.root, 'h1', 'Vai trò'))
  })
})

describe('roles list', () => {
  it('shows each role as openable: its name and a detail link lead to the role', async () => {
    const { app } = await backend('/admin/roles', [role('r-1', 'Thu ngân', false)])
    const detail = await findBy(app, () => {
      const link = app.root.querySelector('a[aria-label="Xem chi tiết Thu ngân"]')
      expect(link).not.toBeNull()
      return link
    })
    expect(detail?.getAttribute('href')).toBe('/admin/roles/r-1')
    expect(byText(app.root, 'a', 'Thu ngân').getAttribute('href')).toBe('/admin/roles/r-1')
  })
})

import { BreakpointObserver } from '@angular/cdk/layout'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { type Role, RoleSchema, RoleService } from '@vietstar/api-client/identity/roles'
import { SystemService } from '@vietstar/api-client/system'
import { BehaviorSubject } from 'rxjs'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { part } from '../../../../testing/operations-menu'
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
  texts,
  type,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
afterEach(() => {
  vi.restoreAllMocks()
})

// Ported from 213da57:apps/web/src/features/identity/roles/role-editor-page.test.tsx:
// the requests the role editor sends and what it shows for system and custom roles.

const CATALOG = ['catalog.products.read', 'catalog.products.update', 'catalog.products.publish', 'identity.users.read']

const ALL = [P.rolesRead, P.rolesCreate, P.rolesUpdate, P.rolesDelete, P.permissionsRead]

function role(id: string, name: string, system: boolean, permissionCodes: string[] = []): Role {
  return create(RoleSchema, { id, name, description: '', system, permissionCodes, version: 3n })
}

/** The backend; `refusals` are the codes the permission catalog answers with first, one per request. */
async function backend(path: string, initial: Role[] = [], codes: readonly string[] = CATALOG, refusals: Code[] = []) {
  const roles = new Map(initial.map((r) => [r.id, r]))
  const sent: Record<'create' | 'update' | 'remove', unknown[]> = { create: [], update: [], remove: [] }
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(ALL) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(PermissionService, {
      listPermissions: () => {
        const refusal = refusals.shift()
        if (refusal !== undefined) throw new ConnectError('refused', refusal)
        return { permissions: codes.map((code) => ({ code, description: '' })) }
      },
    })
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
    await findBy(app, () => checkboxNamed(app.root, 'Sản phẩm (website): Sửa'))
    await type(app, fieldByLabel(app.root, /^Tên/), '  Biên tập viên  ')
    await click(app, checkboxNamed(app.root, 'Người dùng: Xem'))
    await click(app, checkboxNamed(app.root, 'Sản phẩm (website): Sửa'))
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

  it('offers to load a failed permission catalog again, keeps what was typed and creates nothing before', async () => {
    const { app, sent } = await backend('/admin/roles/new', [], CATALOG, [Code.Internal])
    const retry = await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    await type(app, fieldByLabel(app.root, /^Tên/), 'Biên tập viên')
    await type(app, fieldByLabel(app.root, 'Mô tả'), 'Sửa sản phẩm')
    const save = byText(app.root, 'button', 'Tạo vai trò') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    app.root.querySelector('vs-role-form form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    await app.stable()
    expect(sent.create).toEqual([])

    await click(app, retry)
    await click(app, await findBy(app, () => checkboxNamed(app.root, 'Người dùng: Xem')))
    expect((fieldByLabel(app.root, /^Tên/) as HTMLInputElement).value).toBe('Biên tập viên')
    expect((fieldByLabel(app.root, 'Mô tả') as HTMLTextAreaElement).value).toBe('Sửa sản phẩm')
    expect(save.disabled).toBe(false)
    await click(app, save)
    await findBy(app, () => {
      expect(sent.create).toMatchObject([{ name: 'Biên tập viên', description: 'Sửa sản phẩm', permissionCodes: ['identity.users.read'] }])
    })
  })

  it.each([
    [Code.Internal, 'Đã xảy ra lỗi không mong muốn. Vui lòng thử lại.', 1],
    [Code.PermissionDenied, 'Bạn không có quyền xem danh mục quyền.', 0],
  ])('names the permissions of a role whose catalog fails with %s, and saves nothing', async (code, text, retries) => {
    const { app } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])], CATALOG, [code])
    await findBy(app, () => {
      expect(hasText(app.root, text)).toBe(true)
    })
    expect(allByText(app.root, 'nz-tag', 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ')).toHaveLength(1)
    expect(allByText(app.root, 'button', 'Thử lại')).toHaveLength(retries)
    expect((byText(app.root, 'button', 'Lưu') as HTMLButtonElement).disabled).toBe(true)
  })

  it('selects a whole permission group at once', async () => {
    const { app } = await backend('/admin/roles/new')
    await findBy(app, () => checkboxNamed(app.root, 'Sản phẩm (website): Xem'))
    const row = byText(app.root, 'td span', 'Sản phẩm (website)').closest('tr')
    if (!row) throw new Error('no catalog.products row')
    await click(app, checkboxNamed(row, /^Chọn tất cả quyền của nhóm /))
    expect(checkboxNamed(app.root, 'Sản phẩm (website): Xem').checked).toBe(true)
    expect(checkboxNamed(app.root, 'Sản phẩm (website): Sửa').checked).toBe(true)
    expect(checkboxNamed(app.root, 'Người dùng: Xem').checked).toBe(false)
  })

  it("lists a group's other actions by name and marks a missing action as unavailable", async () => {
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const publish = await findBy(app, () => checkboxNamed(app.root, 'Sản phẩm (website): Hiển thị / ngừng hiển thị'))
    // A dash with its explanation in the cell's text, not a checkbox that looks like an unselected action.
    const missing = byText(app.root, 'td', /Sản phẩm \(website\) không có thao tác Xóa$/)
    expect(missing.querySelector('input')).toBeNull()
    expect(allByText(app.root, 'td', '—Nhóm Người dùng không có thao tác khác')).toHaveLength(1)
    await click(app, publish)
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(sent.update).toEqual([expect.objectContaining({ permissionCodes: ['catalog.products.publish', 'catalog.products.read'] })])
    })
  })

  it('shows a partly selected group as mixed, and selects the rest of it', async () => {
    const { app } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const name = /^Chọn tất cả quyền của nhóm Sản phẩm/
    const group = await findBy(app, () => checkboxNamed(app.root, name))
    expect([group.indeterminate, group.checked]).toEqual([true, false])
    expect(hasText(app.root, 'Chọn tất cả quyền của nhóm Sản phẩm (website) (đã chọn 1/3)')).toBe(true)
    await click(app, group)
    expect([group.indeterminate, group.checked]).toEqual([false, true])
    expect(hasText(app.root, 'Đã chọn 3/4 quyền')).toBe(true)
    await click(app, group)
    expect([group.indeterminate, group.checked]).toEqual([false, false])
    expect(hasText(app.root, 'Đã chọn 0/4 quyền')).toBe(true)
  })

  it('submits exactly the permissions of a template after one of them is changed', async () => {
    const { app, sent } = await backend('/admin/roles/new', [], Object.values(P))
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Nhân viên kho')))
    const total = Object.values(P).length
    expect(hasText(app.root, `Đã chọn 4/${total} quyền`)).toBe(true)
    await click(app, checkboxNamed(app.root, 'Kho: Nhập kho'))
    await click(app, checkboxNamed(app.root, 'Nhật ký vận hành: Xem'))
    expect(hasText(app.root, `Đã chọn 4/${total} quyền`)).toBe(true)
    await click(app, byText(app.root, 'button', 'Tạo vai trò'))
    await findBy(app, () => {
      expect(sent.create).toEqual([
        expect.objectContaining({ permissionCodes: [P.operationsAuditRead, P.branchesRead, P.ingredientsRead, P.stockRead] }),
      ])
    })
  })

  it('orders the checkboxes as shown: the group, then its actions from left to right', async () => {
    const { app } = await backend('/admin/roles/new')
    await findBy(app, () => checkboxNamed(app.root, 'Người dùng: Xem'))
    expect(texts(app.root, 'vs-permission-matrix label')).toEqual([
      'Chọn tất cả quyền của nhóm Sản phẩm (website) (đã chọn 0/3)',
      'Sản phẩm (website): Xem',
      'Sản phẩm (website): Sửa',
      'Sản phẩm (website): Hiển thị / ngừng hiển thị',
      'Chọn tất cả quyền của nhóm Người dùng (đã chọn 0/1)',
      'Người dùng: Xem',
    ])
  })

  it('lists the labelled actions of each group in a narrow window', async () => {
    const matches = new BehaviorSubject({ matches: true, breakpoints: {} })
    vi.spyOn(BreakpointObserver.prototype, 'observe').mockReturnValue(matches)
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const products = await findBy(app, () => part(app.root, 'ul[aria-label="Thao tác của nhóm Sản phẩm (website)"]'))
    expect(app.root.querySelector('vs-permission-matrix table')).toBeNull()
    expect(texts(products, 'li')).toEqual([
      'Sản phẩm (website): Xem',
      'Sản phẩm (website): Sửa',
      'Sản phẩm (website): Hiển thị / ngừng hiển thị',
    ])
    expect(checkboxNamed(app.root, /^Chọn tất cả quyền của nhóm Sản phẩm/).indeterminate).toBe(true)
    await click(app, checkboxNamed(products, 'Sản phẩm (website): Sửa'))
    await click(app, byText(app.root, 'button', 'Lưu'))
    await findBy(app, () => {
      expect(sent.update).toEqual([expect.objectContaining({ permissionCodes: ['catalog.products.read', 'catalog.products.update'] })])
    })
  })

  it('saves a custom role with its expected version', async () => {
    const { app, sent } = await backend('/admin/roles/r-1', [role('r-1', 'Kho', false, ['catalog.products.read'])])
    const description = await findBy(app, () => fieldByLabel(app.root, 'Mô tả'))
    expect(texts(app.root, 'h1')).toEqual(['Kho'])
    await type(app, description, 'Quản lý kho')
    await click(app, await findBy(app, () => checkboxNamed(app.root, 'Sản phẩm (website): Sửa')))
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
    const { app } = await backend('/admin/roles/r-sys', [role('r-sys', 'Administrator', true, ['identity.users.read'])])
    await findBy(app, () => {
      expect(hasText(app.root, 'Đây là vai trò hệ thống do máy chủ quản lý, không thể chỉnh sửa hoặc xóa.')).toBe(true)
    })
    // The heading names the built-in role in Vietnamese; the field keeps the name the server stores.
    expect(texts(app.root, 'h1')).toEqual(['Quản trị viên'])
    expect(hasText(app.root, 'Vai trò có sẵn, luôn giữ mọi quyền trên toàn hệ thống.')).toBe(true)
    const name = fieldByLabel(app.root, /^Tên/) as HTMLInputElement
    expect([name.value, name.hasAttribute('readonly')]).toEqual(['Administrator', true])
    expect((fieldByLabel(app.root, 'Mô tả') as HTMLTextAreaElement).value).toBe('Vai trò có sẵn, luôn giữ mọi quyền trên toàn hệ thống.')
    expect((await findBy(app, () => checkboxNamed(app.root, 'Người dùng: Xem'))).disabled).toBe(true)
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

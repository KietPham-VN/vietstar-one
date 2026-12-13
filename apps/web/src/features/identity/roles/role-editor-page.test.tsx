import { create } from '@bufbuild/protobuf'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleSchema, RoleService } from '@vietstar/api-client/identity/roles'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../../i18n/vi'
import { clearCsrfToken } from '../../../lib/csrf'
import { P } from '../../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../../test/render-app'

/**
 * Characterization of the role editor before its B9 decomposition: the
 * requests it sends and what it shows for system and custom roles.
 */

const CATALOG = [
  { code: 'catalog.products.read', description: 'Xem sản phẩm' },
  { code: 'catalog.products.update', description: 'Sửa sản phẩm' },
  { code: 'identity.users.read', description: 'Xem người dùng' },
]

const ALL = [P.rolesRead, P.rolesCreate, P.rolesUpdate, P.rolesDelete, P.permissionsRead]

function backend(path: string, roles: Record<string, ReturnType<typeof role>> = {}) {
  const sent: Record<string, unknown[]> = { create: [], update: [], remove: [] }
  const app = createTestApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(ALL) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(PermissionService, { listPermissions: () => ({ permissions: CATALOG }) })
    router.service(RoleService, {
      listRoles: () => ({ roles: Object.values(roles) }),
      getRole: (req) => ({ role: roles[req.roleId] }),
      createRole: (req) => {
        sent.create.push(req)
        const created = role('r-new', req.name, false, req.permissionCodes)
        roles[created.id] = created
        return { role: created }
      },
      updateRole: (req) => {
        sent.update.push(req)
        const current = roles[req.roleId]
        if (!current) throw new Error('unknown role')
        roles[req.roleId] = { ...current, name: req.name, description: req.description, permissionCodes: req.permissionCodes, version: current.version + 1n }
        return { role: roles[req.roleId] }
      },
      deleteRole: (req) => {
        sent.remove.push(req)
        delete roles[req.roleId]
        return {}
      },
    })
  })
  return { app, sent }
}

function role(id: string, name: string, system: boolean, permissionCodes: string[] = []) {
  return create(RoleSchema, { id, name, description: '', system, permissionCodes, version: 3n })
}

const editor = viText.roles.editor

describe('role editor (characterization)', () => {
  beforeEach(() => clearCsrfToken())

  it('creates a role with trimmed details, sorted permissions and an idempotency key', async () => {
    const { app, sent } = backend('/admin/roles/new')
    renderApp(app)
    expect(await screen.findByRole('checkbox', { name: 'catalog.products.update' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(new RegExp(viText.fields.name)), { target: { value: '  Biên tập viên  ' } })
    fireEvent.click(screen.getByRole('checkbox', { name: 'identity.users.read' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'catalog.products.update' }))
    expect(screen.getByText(viText.ui.roles.selected.replace('{{count}}', '2').replace('{{total}}', '3'))).toBeInTheDocument()

    await act(async () => fireEvent.click(screen.getByRole('button', { name: editor.create })))
    expect(await screen.findByText(editor.created)).toBeInTheDocument()
    expect(sent.create).toHaveLength(1)
    expect(sent.create[0]).toMatchObject({
      name: 'Biên tập viên',
      description: '',
      permissionCodes: ['catalog.products.update', 'identity.users.read'],
    })
    expect((sent.create[0] as { idempotencyKey: string }).idempotencyKey).not.toBe('')
    // Lands on the new role's page.
    expect(await screen.findByRole('heading', { name: 'Biên tập viên' })).toBeInTheDocument()
  })

  it('selects a whole permission group at once', async () => {
    const { app } = backend('/admin/roles/new')
    renderApp(app)
    await screen.findByRole('checkbox', { name: 'catalog.products.read' })
    const row = screen.getByText('catalog.products', { selector: 'code' }).closest('tr') as HTMLElement
    const prefix = viText.ui.roles.toggleGroup.split('{{')[0] as string
    fireEvent.click(within(row).getByRole('checkbox', { name: new RegExp(`^${prefix}`) }))
    expect(screen.getByRole('checkbox', { name: 'catalog.products.read' })).toHaveAttribute('data-state', 'checked')
    expect(screen.getByRole('checkbox', { name: 'catalog.products.update' })).toHaveAttribute('data-state', 'checked')
    expect(screen.getByRole('checkbox', { name: 'identity.users.read' })).toHaveAttribute('data-state', 'unchecked')
  })

  it('saves a custom role with its expected version', async () => {
    const { app, sent } = backend('/admin/roles/r-1', { 'r-1': role('r-1', 'Kho', false, ['catalog.products.read']) })
    renderApp(app)
    const description = await screen.findByLabelText(viText.fields.description)
    fireEvent.change(description, { target: { value: 'Quản lý kho' } })
    fireEvent.click(await screen.findByRole('checkbox', { name: 'catalog.products.update' }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: viText.common.save })))
    expect(await screen.findByText(editor.saved)).toBeInTheDocument()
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
    const { app } = backend('/admin/roles/r-sys', { 'r-sys': role('r-sys', 'Quản trị hệ thống', true, ['identity.users.read']) })
    renderApp(app)
    expect(await screen.findByText(editor.systemReadOnly)).toBeInTheDocument()
    expect(screen.getByLabelText(new RegExp(viText.fields.name))).toHaveAttribute('readonly')
    expect(await screen.findByRole('checkbox', { name: 'identity.users.read' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: viText.common.save })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: viText.common.delete })).not.toBeInTheDocument()
  })

  it('deletes a custom role after confirmation with its version', async () => {
    const { app, sent } = backend('/admin/roles/r-1', { 'r-1': role('r-1', 'Kho', false) })
    renderApp(app)
    fireEvent.click(await screen.findByRole('button', { name: viText.common.delete }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(editor.deleteTitle)).toBeInTheDocument()
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: viText.common.delete })))
    expect(sent.remove).toEqual([expect.objectContaining({ roleId: 'r-1', expectedVersion: 3n })])
    expect(await screen.findByRole('heading', { name: viText.roles.title })).toBeInTheDocument()
  })
})

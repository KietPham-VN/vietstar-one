import { create } from '@bufbuild/protobuf'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { ScopeKind, UserSchema, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../../../i18n/vi'
import { clearCsrfToken } from '../../../../lib/csrf'
import { P } from '../../../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../../../test/render-app'

/**
 * Characterization of the user detail page before its B9 decomposition:
 * profile save, status and session actions, and role assignment removal.
 */

const STAFF = [P.usersRead, P.usersUpdate, P.usersDisable, P.sessionsRevoke, P.rolesRead, P.rolesAssign, P.permissionsRead, P.permissionsGrant, P.permissionsRevoke]
const GLOBAL = { kind: ScopeKind.GLOBAL }

function backend(path = '/admin/users/u-2') {
  let user = create(UserSchema, {
    id: 'u-2',
    username: 'thu.kho',
    email: 'thu.kho@example.test',
    displayName: 'Thủ kho',
    status: UserStatus.ACTIVE,
    version: 4n,
  })
  let assignments = [{ id: 'a-1', userId: 'u-2', roleId: 'r-1', roleName: 'Kho', scope: GLOBAL }]
  const sent: Record<string, unknown[]> = { update: [], disable: [], enable: [], revoke: [], remove: [] }
  const app = createTestApp(path, (router) => {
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
      listRoles: () => ({ roles: [] }),
      listRoleAssignments: () => ({ assignments }),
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

const detail = viText.users.detail

describe('user detail page (characterization)', () => {
  beforeEach(() => clearCsrfToken())

  it('saves the profile trimmed and lowercased with the expected version', async () => {
    const { app, sent } = backend()
    renderApp(app)
    const email = await screen.findByLabelText(new RegExp(viText.fields.email))
    fireEvent.change(email, { target: { value: '  Thu.Kho@Example.TEST ' } })
    fireEvent.change(screen.getByLabelText(new RegExp(viText.fields.displayName)), { target: { value: ' Thủ kho chính ' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: viText.common.save })))
    expect(await screen.findByText(detail.saved)).toBeInTheDocument()
    expect(sent.update).toEqual([
      expect.objectContaining({ userId: 'u-2', expectedVersion: 4n, email: 'thu.kho@example.test', displayName: 'Thủ kho chính' }),
    ])
  })

  it('disables and re-enables the account after confirmation, each with the current version', async () => {
    const { app, sent } = backend()
    renderApp(app)
    fireEvent.click(await screen.findByRole('button', { name: detail.disable }))
    let dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(detail.disableTitle)).toBeInTheDocument()
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: detail.disable })))
    expect(sent.disable).toEqual([expect.objectContaining({ userId: 'u-2', expectedVersion: 4n })])

    fireEvent.click(await screen.findByRole('button', { name: detail.enable }))
    dialog = await screen.findByRole('alertdialog')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: detail.enable })))
    expect(sent.enable).toEqual([expect.objectContaining({ userId: 'u-2', expectedVersion: 5n })])
  })

  it('revokes every session of the user and reports how many', async () => {
    const { app, sent } = backend()
    renderApp(app)
    fireEvent.click(await screen.findByRole('button', { name: detail.revokeSessions }))
    const dialog = await screen.findByRole('alertdialog')
    expect(within(dialog).getByText(detail.revokeSessionsTitle)).toBeInTheDocument()
    await act(async () => fireEvent.click(within(dialog).getAllByRole('button').at(-1) as HTMLElement))
    expect(sent.revoke).toEqual([expect.objectContaining({ userId: 'u-2' })])
    expect(await screen.findByText(detail.revokedSessions.replace('{{count}}', '3'))).toBeInTheDocument()
  })

  it('removes a role assignment from the access tab after confirmation', async () => {
    const { app, sent } = backend('/admin/users/u-2?tab=access')
    renderApp(app)
    const table = await screen.findByRole('table', { name: viText.users.assignments.title })
    expect(await within(table).findByText('Kho')).toBeInTheDocument()
    fireEvent.click(within(table).getByRole('button', { name: viText.users.assignments.remove }))
    const dialog = await screen.findByRole('alertdialog')
    await act(async () => fireEvent.click(within(dialog).getByRole('button', { name: viText.users.assignments.remove })))
    expect(sent.remove).toEqual([expect.objectContaining({ assignmentId: 'a-1' })])
    expect(await within(table).findByText(viText.users.assignments.empty)).toBeInTheDocument()
  })

  it('shows effective permissions on the effective tab', async () => {
    const { app } = backend('/admin/users/u-2?tab=effective')
    renderApp(app)
    const table = await screen.findByRole('table', { name: viText.users.effective.title })
    expect(await within(table).findByText('catalog.products.read')).toBeInTheDocument()
  })
})

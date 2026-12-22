import { create } from '@bufbuild/protobuf'
import { ScopeKind, UserSchema, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { RoleService } from '@vietstar/api-client/identity/roles'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import { currentUser, findBy, hasText, preloadApp, PRELOAD_TIMEOUT_MS, renderApp, tableByCaption } from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const STAFF = [P.usersRead, P.rolesRead, P.rolesAssign, P.permissionsRead, P.permissionsGrant, P.permissionsRevoke]
const at = (branch: string) => ({ kind: ScopeKind.BRANCH, resourceId: branch })
const BRANCHES = [
  { id: 'b-1', code: 'Q1', name: 'Quận 1', active: true },
  { id: 'b-2', code: 'Q3', name: 'Quận 3', active: true },
  { id: 'b-3', code: 'TD', name: 'Thủ Đức', active: true },
]

/** A user with five branch-scoped grants, and a count of the lookups the page sends. */
async function open(path: string, permissions: string[]) {
  const calls = { branches: 0, permissions: 0 }
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(permissions) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    router.service(UserService, {
      getUser: () => ({
        user: create(UserSchema, {
          id: 'u-2',
          username: 'thu.kho',
          email: 'thu.kho@example.test',
          displayName: 'Thủ kho',
          status: UserStatus.ACTIVE,
          version: 4n,
        }),
      }),
    })
    router.service(RoleService, {
      listRoles: () => ({ roles: [{ id: 'r-2', name: 'Bán hàng' }] }),
      listRoleAssignments: () => ({
        assignments: BRANCHES.map((branch, index) => ({
          id: `a-${String(index)}`,
          userId: 'u-2',
          roleId: 'r-1',
          roleName: 'Thu ngân',
          scope: at(branch.id),
        })),
      }),
    })
    router.service(PermissionService, {
      listPermissions: () => {
        calls.permissions++
        return { permissions: [{ code: 'catalog.products.read', description: '' }] }
      },
      listPermissionGrants: () => ({
        grants: [
          { id: 'g-1', userId: 'u-2', permissionCode: 'catalog.products.read', scope: at('b-1') },
          { id: 'g-2', userId: 'u-2', permissionCode: 'catalog.products.read', scope: at('b-2') },
        ],
      }),
      getEffectivePermissions: () => ({ permissions: BRANCHES.map((branch) => ({ code: 'catalog.products.read', scope: at(branch.id) })) }),
    })
    router.service(BranchService, {
      listBranches: () => {
        calls.branches++
        return { branches: BRANCHES }
      },
    })
  })
  return { app, calls }
}

describe('lookups of a user’s access screens', () => {
  it('names every branch scope from one branch list and one permission catalog', async () => {
    const { app, calls } = await open('/admin/users/u-2?tab=access', [...STAFF, P.branchesRead])

    const roles = await findBy(app, () => tableByCaption(app.root, 'Vai trò được gán'))
    await app.stable()
    await findBy(app, () => {
      if (!hasText(roles, 'TD · Thủ Đức')) throw new Error('branch names not shown yet')
    })

    expect(hasText(roles, 'Q1 · Quận 1')).toBe(true)
    expect(hasText(app.root, 'Q3 · Quận 3')).toBe(true)
    // Five scope labels, two scope fields and the grant form: one call each.
    expect(calls).toEqual({ branches: 1, permissions: 1 })
  })

  it('asks for no branch list when the user may not list branches', async () => {
    const { app, calls } = await open('/admin/users/u-2?tab=access', STAFF)

    const roles = await findBy(app, () => tableByCaption(app.root, 'Vai trò được gán'))
    await app.stable()

    expect(hasText(roles, 'Không xem được tên')).toBe(true)
    expect(calls.branches).toBe(0)
  })
})

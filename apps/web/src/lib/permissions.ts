import { type EffectivePermission, ScopeKind } from '@vietstar/api-client/identity'

export const P = {
  usersRead: 'identity.users.read',
  usersCreate: 'identity.users.create',
  usersUpdate: 'identity.users.update',
  usersDisable: 'identity.users.disable',
  rolesRead: 'identity.roles.read',
  rolesCreate: 'identity.roles.create',
  rolesUpdate: 'identity.roles.update',
  rolesDelete: 'identity.roles.delete',
  rolesAssign: 'identity.roles.assign',
  permissionsRead: 'identity.permissions.read',
  permissionsGrant: 'identity.permissions.grant',
  permissionsRevoke: 'identity.permissions.revoke',
  sessionsRevoke: 'identity.sessions.revoke',
  auditRead: 'identity.audit.read',
  productsRead: 'catalog.products.read',
  productsCreate: 'catalog.products.create',
  productsUpdate: 'catalog.products.update',
  productsPublish: 'catalog.products.publish',
  productsArchive: 'catalog.products.archive',
  photosManage: 'catalog.photos.manage',
  siteUpdate: 'catalog.site.update',
} as const

export type PermissionCode = (typeof P)[keyof typeof P]

/**
 * UX-only check: the server enforces authorization on every call. A permission
 * counts as held when any effective grant has the code with a global scope.
 */
export function hasGlobalPermission(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)
}

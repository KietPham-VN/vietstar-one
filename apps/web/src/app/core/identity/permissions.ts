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
  leadsRead: 'catalog.leads.read',
  leadsManage: 'catalog.leads.manage',
  leadsDelete: 'catalog.leads.delete',
  branchesRead: 'operations.branches.read',
  branchesManage: 'operations.branches.manage',
  tablesManage: 'operations.tables.manage',
  menuRead: 'operations.menu.read',
  menuManage: 'operations.menu.manage',
  branchMenuManage: 'operations.branch_menu.manage',
  ingredientsRead: 'operations.ingredients.read',
  ingredientsManage: 'operations.ingredients.manage',
  recipesRead: 'operations.recipes.read',
  recipesManage: 'operations.recipes.manage',
  stockRead: 'operations.stock.read',
  stockReceive: 'operations.stock.receive',
  ordersRead: 'operations.orders.read',
  ordersCreate: 'operations.orders.create',
  ordersPrepare: 'operations.orders.prepare',
  paymentsCollect: 'operations.payments.collect',
  shiftsRead: 'operations.shifts.read',
  shiftsOpen: 'operations.shifts.open',
  reportsSales: 'operations.reports.sales',
  operationsAuditRead: 'operations.audit.read',
} as const

export type PermissionCode = (typeof P)[keyof typeof P]

/**
 * UX-only check: the server enforces authorization on every call. A permission
 * counts as held when any effective grant has the code with a global scope.
 */
export function hasGlobalPermission(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)
}

/**
 * The operations permissions a branch grant may carry (ADR 0014): `operations.*` except the three the server checks
 * company-wide only. Every other code counts only at Global here, as on the server. Recipes became branchable in 06.3:
 * a branch grant manages that branch's own recipes.
 */
const COMPANY_ONLY: ReadonlySet<string> = new Set([P.branchesManage, P.menuManage, P.ingredientsManage])

/** Whether a grant of the code may name a branch (the server's branch registry decides the same). */
export function branchable(code: string): boolean {
  return code.startsWith('operations.') && !COMPANY_ONLY.has(code)
}

/** Whether a grant of `code` at this scope counts at `branchId` (any branch when omitted). */
function counts(grant: EffectivePermission, code: string, branchId?: string): boolean {
  if (grant.code !== code) return false
  if (grant.scope?.kind === ScopeKind.GLOBAL) return true
  return (
    branchable(code) &&
    grant.scope?.kind === ScopeKind.BRANCH &&
    !!grant.scope.resourceId &&
    (branchId === undefined || grant.scope.resourceId === branchId)
  )
}

/**
 * Whether the permission is held at Global or at one branch or more: what opens a page or a navigation item. The page
 * then works at a branch where it is held (`holdsAt`). UX only.
 */
export function holdsSomewhere(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => counts(p, code))
}

/** Whether the permission is held at `branchId`: a Global grant, or a grant at that branch. UX only. */
export function holdsAt(permissions: readonly EffectivePermission[], code: PermissionCode, branchId: string): boolean {
  return permissions.some((p) => counts(p, code, branchId))
}

/** Where the permission is held: every branch (a Global grant), or the identifiers of the branches named by grants. */
export type BranchReach = 'all' | ReadonlySet<string>

// eslint-disable-next-line sonarjs/function-return-type -- BranchReach is a deliberate union: 'all' for a Global grant, else the branch ids
export function branchesWith(permissions: readonly EffectivePermission[], code: PermissionCode): BranchReach {
  if (permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)) return 'all'
  return new Set(permissions.filter((p) => counts(p, code) && p.scope?.kind === ScopeKind.BRANCH).map((p) => p.scope?.resourceId ?? ''))
}

/** Whether a reach includes a branch. */
export function reaches(reach: BranchReach, branchId: string): boolean {
  return reach === 'all' || reach.has(branchId)
}

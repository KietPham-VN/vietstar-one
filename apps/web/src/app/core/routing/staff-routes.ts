import type { EffectivePermission } from '@vietstar/api-client/identity'
import { holdsSomewhere, P, type PermissionCode } from '../identity/permissions'
import { safeRedirectTarget, STAFF_HOME } from './public-paths'

/**
 * The staff pages and the permission each needs (UX only: the server
 * authorizes every call). The route configuration reads the permission from
 * here (route data), and the sign-in flow uses the table to avoid returning
 * a user to a page that does not exist or that they cannot open. A test
 * checks that the router and this table agree.
 */
export interface StaffRoute {
  /** Angular route path below the shell; `:name` marks a parameter. */
  readonly path: string
  /** The page's own permission, named on the permission-denied page. */
  readonly permission?: PermissionCode
  /** The other permissions the page's reads need (the branch, menu or ingredient lists it looks up). */
  readonly needs?: readonly PermissionCode[]
}

export const STAFF_ROUTES: readonly StaffRoute[] = [
  { path: 'dashboard' },
  { path: 'profile' },
  { path: 'sessions' },
  { path: 'admin/users', permission: P.usersRead },
  { path: 'admin/users/new', permission: P.usersCreate },
  { path: 'admin/users/:userId', permission: P.usersRead },
  { path: 'admin/roles', permission: P.rolesRead },
  { path: 'admin/roles/new', permission: P.rolesCreate },
  { path: 'admin/roles/:roleId', permission: P.rolesRead },
  { path: 'admin/audit', permission: P.auditRead },
  { path: 'admin/products', permission: P.productsRead },
  { path: 'admin/products/new', permission: P.productsCreate },
  { path: 'admin/products/:productId', permission: P.productsRead },
  { path: 'admin/site', permission: P.siteUpdate },
  { path: 'admin/leads', permission: P.leadsRead },
  { path: 'operations/branches', permission: P.branchesRead },
  { path: 'operations/branches/new', permission: P.branchesManage },
  { path: 'operations/branches/:code', permission: P.branchesRead, needs: [P.menuRead] },
  { path: 'operations/branches/:code/menu', permission: P.branchesRead, needs: [P.menuRead] },
  { path: 'operations/menu', permission: P.menuRead },
  { path: 'operations/menu/items/new', permission: P.menuManage, needs: [P.menuRead] },
  { path: 'operations/menu/items/:itemId', permission: P.menuRead },
  { path: 'operations/menu/modifier-groups/new', permission: P.menuManage, needs: [P.menuRead] },
  { path: 'operations/menu/modifier-groups/:groupId', permission: P.menuRead },
  { path: 'operations/ingredients', permission: P.ingredientsRead },
  { path: 'operations/recipes', permission: P.recipesRead, needs: [P.menuRead] },
  { path: 'operations/recipes/modifiers/:modifierId', permission: P.recipesRead, needs: [P.menuRead] },
  { path: 'operations/recipes/:variantId', permission: P.recipesRead, needs: [P.menuRead] },
  { path: 'operations/stock', permission: P.stockRead, needs: [P.branchesRead] },
  { path: 'operations/stock/coffee-batch', permission: P.stockReceive, needs: [P.branchesRead, P.ingredientsRead, P.stockRead] },
  { path: 'operations/stock/receive', permission: P.stockReceive, needs: [P.branchesRead, P.ingredientsRead] },
  { path: 'operations/figures', permission: P.reportsSales, needs: [P.branchesRead] },
  { path: 'operations/audit', permission: P.operationsAuditRead, needs: [P.branchesRead] },
  // The POS frame (features/pos), outside the shell.
  { path: 'pos', permission: P.ordersRead, needs: [P.branchesRead] },
  { path: 'pos/:branch', permission: P.ordersCreate, needs: [P.branchesRead, P.shiftsRead, P.menuRead, P.ordersRead] },
  { path: 'pos/:branch/orders', permission: P.ordersRead, needs: [P.branchesRead] },
  { path: 'pos/:branch/preparation', permission: P.ordersPrepare, needs: [P.branchesRead, P.ordersRead] },
]

/** Every permission a staff route needs: its own first, then the lookups of its page. */
export function routePermissions(route: StaffRoute): PermissionCode[] {
  return [...(route.permission ? [route.permission] : []), ...(route.needs ?? [])]
}

/** The permissions of the staff route at `path`; throws for a path the table does not list. */
export function staffPermissions(path: string): PermissionCode[] {
  const route = STAFF_ROUTES.find((candidate) => candidate.path === path)
  if (!route) throw new Error(`no staff route ${path}`)
  return routePermissions(route)
}

/** Whether a user holding `can` may open the staff page at `pathname` (true for a path that is not a staff page). */
export function canOpenStaffPath(pathname: string, can: (code: PermissionCode) => boolean): boolean {
  const route = matchStaffRoute(pathname)
  return !route || routePermissions(route).every(can)
}

/** The staff route a pathname opens, literal segments before parameters (`new` before `:userId`). */
export function matchStaffRoute(pathname: string): StaffRoute | undefined {
  const segments = pathname.split('/').filter(Boolean)
  const candidates = STAFF_ROUTES.filter((route) => {
    const pattern = route.path.split('/')
    return pattern.length === segments.length && pattern.every((part, index) => part.startsWith(':') || part === segments[index])
  })
  // The most literal match wins, as the router orders its routes.
  return candidates.toSorted(
    (a, b) =>
      b.path.split('/').filter((part) => !part.startsWith(':')).length - a.path.split('/').filter((part) => !part.startsWith(':')).length,
  )[0]
}

/**
 * Where to go after signing in: the preserved `redirect` (pathname, query and
 * fragment) when it is a safe same-origin staff page that exists and, once the
 * user is known, that they may open; the staff home page otherwise. The
 * redirect may have been saved for another user, or for permissions since
 * withdrawn. Without `permissions` (before sign-in, when building the
 * Keycloak return address) only the page's existence is checked.
 */
export function postLoginTarget(redirect: string | undefined, permissions?: readonly EffectivePermission[]): string {
  const target = safeRedirectTarget(redirect)
  if (target === STAFF_HOME) return target
  const pathname = target.split(/[?#]/, 1)[0] ?? ''
  const route = matchStaffRoute(pathname)
  if (!route) return STAFF_HOME
  if (permissions && !routePermissions(route).every((code) => holdsSomewhere(permissions, code))) return STAFF_HOME
  return target
}

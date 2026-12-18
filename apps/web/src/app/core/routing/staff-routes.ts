import type { EffectivePermission } from '@vietstar/api-client/identity'
import { hasGlobalPermission, P, type PermissionCode } from '../identity/permissions'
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
  readonly permission?: PermissionCode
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
  { path: 'operations/branches', permission: P.branchesRead },
  { path: 'operations/branches/new', permission: P.branchesManage },
  { path: 'operations/branches/:code', permission: P.branchesRead },
  { path: 'operations/menu', permission: P.menuRead },
  { path: 'operations/menu/items/new', permission: P.menuManage },
  { path: 'operations/ingredients', permission: P.ingredientsRead },
  { path: 'operations/recipes', permission: P.recipesRead },
  { path: 'operations/recipes/:variantId', permission: P.recipesRead },
  { path: 'operations/stock', permission: P.stockRead },
  { path: 'operations/stock/receive', permission: P.stockReceive },
  { path: 'operations/figures', permission: P.reportsSales },
  // The POS frame (features/pos), outside the shell.
  { path: 'pos', permission: P.ordersRead },
  { path: 'pos/:branch', permission: P.ordersCreate },
  { path: 'pos/:branch/preparation', permission: P.ordersPrepare },
]

/** The permission of the staff route at `path`; throws for a path the table does not list. */
export function staffPermission(path: string): PermissionCode | undefined {
  const route = STAFF_ROUTES.find((candidate) => candidate.path === path)
  if (!route) throw new Error(`no staff route ${path}`)
  return route.permission
}

/** The staff route a pathname opens, literal segments before parameters (`new` before `:userId`). */
export function matchStaffRoute(pathname: string): StaffRoute | undefined {
  const segments = pathname.split('/').filter(Boolean)
  const candidates = STAFF_ROUTES.filter((route) => {
    const pattern = route.path.split('/')
    return pattern.length === segments.length && pattern.every((part, index) => part.startsWith(':') || part === segments[index])
  })
  // The most literal match wins, as the router orders its routes.
  return candidates.sort(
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
  if (permissions && route.permission && !hasGlobalPermission(permissions, route.permission)) return STAFF_HOME
  return target
}

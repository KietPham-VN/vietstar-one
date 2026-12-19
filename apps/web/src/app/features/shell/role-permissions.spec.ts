import { create } from '@bufbuild/protobuf'
import { type EffectivePermission, EffectivePermissionSchema, ScopeKind } from '@vietstar/api-client/identity'
import { describe, expect, it } from 'vitest'
import { NAV_SECTIONS, QUICK_ACTIONS, visible } from './navigation'
import { hasGlobalPermission, P, type PermissionCode } from '../../core/identity/permissions'
import { canOpenStaffPath, postLoginTarget, routePermissions, STAFF_ROUTES } from '../../core/routing/staff-routes'

// The minimum permission sets of docs/epics/multi-branch-sales-operations/implementation-plan-06.1.md, section 6.
// Until 06.2 only Global grants exist, and the web application counts Global grants only.

interface Role {
  readonly codes: readonly PermissionCode[]
  /** Every Operations page the set opens: the role's work pages and the read-only pages its lookups also open. */
  readonly pages: readonly string[]
  /** Codes used by an action inside a page (open a shift, take cash, list an item) rather than to open one. */
  readonly actions: readonly PermissionCode[]
}

const ROLES: Record<string, Role> = {
  cashier: {
    codes: [P.branchesRead, P.menuRead, P.shiftsRead, P.shiftsOpen, P.ordersRead, P.ordersCreate, P.paymentsCollect],
    pages: ['/pos', '/pos/Q1', '/operations/branches', '/operations/branches/Q1', '/operations/menu'],
    actions: [P.shiftsOpen, P.paymentsCollect],
  },
  barista: {
    codes: [P.branchesRead, P.ordersRead, P.ordersPrepare],
    pages: ['/pos', '/pos/Q1/preparation', '/operations/branches'],
    actions: [],
  },
  inventory: {
    codes: [P.branchesRead, P.ingredientsRead, P.stockRead, P.stockReceive],
    pages: ['/operations/branches', '/operations/ingredients', '/operations/stock', '/operations/stock/receive'],
    actions: [],
  },
  manager: {
    codes: [P.branchesRead, P.menuRead, P.branchMenuManage, P.stockRead, P.ordersRead, P.reportsSales],
    pages: ['/pos', '/operations/branches', '/operations/branches/Q1', '/operations/menu', '/operations/stock', '/operations/figures'],
    actions: [P.branchMenuManage],
  },
}

/** Every Operations and POS address, one per staff route. */
const OPERATIONS_PAGES = [
  '/pos',
  '/pos/Q1',
  '/pos/Q1/preparation',
  '/operations/branches',
  '/operations/branches/new',
  '/operations/branches/Q1',
  '/operations/menu',
  '/operations/menu/items/new',
  '/operations/ingredients',
  '/operations/recipes',
  '/operations/recipes/v-1',
  '/operations/stock',
  '/operations/stock/receive',
  '/operations/figures',
]

const grants = (codes: readonly string[], kind = ScopeKind.GLOBAL): EffectivePermission[] =>
  codes.map((code) => create(EffectivePermissionSchema, { code, scope: { kind, resourceId: kind === ScopeKind.GLOBAL ? '' : 'b-1' } }))

const holding = (permissions: readonly EffectivePermission[]) => (code: PermissionCode) => hasGlobalPermission(permissions, code)

const openable = (permissions: readonly EffectivePermission[]) =>
  OPERATIONS_PAGES.filter((path) => canOpenStaffPath(path, holding(permissions)))

const operationsLinks = (permissions: readonly EffectivePermission[]) =>
  [...NAV_SECTIONS.flatMap((section) => section.items), ...QUICK_ACTIONS]
    .filter((item) => visible([item], holding(permissions)).length > 0)
    .map((item) => item.to)
    .filter((to) => to.startsWith('/pos') || to.startsWith('/operations'))

describe('every staff route', () => {
  it('has one gated address here for every Operations and POS route', () => {
    const operations = STAFF_ROUTES.filter((route) => route.path.startsWith('pos') || route.path.startsWith('operations'))
    expect(new Set(OPERATIONS_PAGES.map((path) => canOpenStaffPath(path, () => false)))).toEqual(new Set([false]))
    expect(OPERATIONS_PAGES).toHaveLength(operations.length)
  })

  it.each(STAFF_ROUTES.filter((route) => (route.needs ?? []).length > 0).map((route) => [route.path, route] as const))(
    'refuses %s when any one of its lookups is missing',
    (_path, route) => {
      const path = `/${route.path.replace(/:[^/]+/g, 'Q1')}`
      const all = routePermissions(route)
      expect(canOpenStaffPath(path, holding(grants(all)))).toBe(true)
      for (const missing of all) {
        expect(canOpenStaffPath(path, holding(grants(all.filter((code) => code !== missing))))).toBe(false)
      }
    },
  )
})

describe.each(Object.entries(ROLES))('the %s role', (_name, role) => {
  it('opens exactly its pages, by navigation and by direct address', () => {
    const permissions = grants(role.codes)
    expect(openable(permissions)).toEqual(role.pages)
    for (const path of OPERATIONS_PAGES) {
      expect(postLoginTarget(path, permissions)).toBe(role.pages.includes(path) ? path : '/dashboard')
    }
  })

  it('is offered in the navigation only the pages it can open', () => {
    const links = operationsLinks(grants(role.codes))
    expect(links.length).toBeGreaterThan(0)
    for (const to of links) expect(role.pages).toContain(to)
  })

  it('needs every code of its set: each opens one of its pages, or is an action inside one', () => {
    for (const missing of role.codes) {
      const fewer = openable(grants(role.codes.filter((code) => code !== missing)))
      if (role.actions.includes(missing)) expect(fewer, `without ${missing}`).toEqual(role.pages)
      else expect(fewer.length, `without ${missing}`).toBeLessThan(role.pages.length)
    }
  })

  it('opens nothing with the same codes granted at a branch (Global grants only until 06.2)', () => {
    const atBranch = grants(role.codes, ScopeKind.BRANCH)
    expect(openable(atBranch)).toEqual([])
    expect(operationsLinks(atBranch)).toEqual([])
    for (const path of role.pages) expect(postLoginTarget(path, atBranch)).toBe('/dashboard')
  })
})

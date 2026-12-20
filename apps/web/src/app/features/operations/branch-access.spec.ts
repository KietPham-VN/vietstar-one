import type { MessageInitShape } from '@bufbuild/protobuf'
import { type ConnectRouter } from '@connectrpc/connect'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { AuthService, type GetCurrentUserResponseSchema } from '@vietstar/api-client/identity/auth'
import { OperationalAuditService } from '@vietstar/api-client/operations/audit'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { findBy, hasText, preloadApp, PRELOAD_TIMEOUT_MS, renderApp } from '../../../testing/render-app'
import { P, type PermissionCode } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  localStorage.clear()
})

// Branch-scoped access in the web application (ADR 0014, increment 06.2): two branches, grants at one of them.
const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const Q2 = { id: 'b-2', code: 'Q2', name: 'Quận 2', address: '2 Thảo Điền', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }

type Grant = [PermissionCode, string]
const global = (code: PermissionCode): Grant => [code, '']
const at = (branchId: string, codes: readonly PermissionCode[]): Grant[] => codes.map((code) => [code, branchId])

function user(grants: readonly Grant[]): MessageInitShape<typeof GetCurrentUserResponseSchema> {
  return {
    user: { id: 'u-1', username: 'staff', email: 'staff@example.test', displayName: 'Staff', status: UserStatus.ACTIVE, version: 1n },
    permissions: grants.map(([code, branchId]) => ({
      code,
      scope: branchId ? { kind: ScopeKind.BRANCH, resourceType: 'branch', resourceId: branchId } : { kind: ScopeKind.GLOBAL },
    })),
    csrfToken: 'csrf',
  }
}

function app(path: string, grants: readonly Grant[], more?: (router: ConnectRouter) => void) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => user(grants) })
    // The server lists only the branches the user may read; both are listed here to show the client checks its own.
    router.service(BranchService, {
      listBranches: () => ({ branches: [Q1, Q2] }),
      listTables: () => ({ tables: [] }),
      getBranchActivity: () => ({ openShift: false, unfinishedOrders: 0 }),
    })
    more?.(router)
  })
}

describe('the POS at a branch', () => {
  it('offers selling and preparation only at the branch that grants them', async () => {
    const view = await app('/pos', at('b-1', [P.branchesRead, P.ordersRead, P.ordersCreate, P.ordersPrepare]))
    await findBy(view, () => {
      expect(hasText(view.root, 'Quận 1')).toBe(true)
    })
    expect(hasText(view.root, 'Quận 2')).toBe(false)
  })

  it('refuses selling at another branch by its address', async () => {
    const codes = [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate]
    const view = await app('/pos/Q2', at('b-1', codes))
    await findBy(view, () => {
      expect(hasText(view.root, 'Không bán hàng được tại chi nhánh này')).toBe(true)
    })
  })
})

describe('the working branch', () => {
  it('chooses the only branch the stock permission reaches', async () => {
    const requested: string[] = []
    const view = await app('/operations/stock', at('b-2', [P.branchesRead, P.stockRead]), (router) => {
      router.service(InventoryService, {
        listStockBalances: (request) => {
          requested.push(request.branchId)
          return { balances: [] }
        },
      })
    })
    await findBy(view, () => {
      expect(requested).toContain('b-2')
    })
    expect(requested).not.toContain('b-1')
    // The label names the select itself (one element with the id).
    const label = view.root.querySelector<HTMLLabelElement>('label[for="stock-branch"]')
    expect(label?.control?.tagName).toBe('SELECT')
    expect(view.root.querySelectorAll('#stock-branch')).toHaveLength(1)
  })
})

describe('the operational audit', () => {
  const audit = (requests: string[]) => (router: ConnectRouter) => {
    router.service(OperationalAuditService, {
      listOperationalAudit: (request) => {
        requests.push(request.branchId)
        return { records: [], nextPageToken: '' }
      },
    })
  }

  it('offers only the branches where the user may read it', async () => {
    const requests: string[] = []
    const view = await app('/operations/audit', at('b-1', [P.branchesRead, P.operationsAuditRead]), audit(requests))
    await findBy(view, () => {
      expect(hasText(view.root, 'Không có bản ghi nào')).toBe(true)
    })
    const options = [...view.root.querySelectorAll<HTMLOptionElement>('#audit-branch option')].map((o) => o.value)
    expect(options).toEqual(['', 'Q1'])
    expect(requests).toEqual([''])
  })

  it('names a branch outside them as not found', async () => {
    const requests: string[] = []
    const view = await app('/operations/audit?branch=Q2', at('b-1', [P.branchesRead, P.operationsAuditRead]), audit(requests))
    await findBy(view, () => {
      expect(hasText(view.root, 'Không tìm thấy chi nhánh')).toBe(true)
    })
    expect(requests).not.toContain('b-2')
  })
})

describe('the branch list', () => {
  it('shows each branch as openable: its code and a detail link lead to the branch', async () => {
    const view = await app('/operations/branches', [global(P.branchesRead)])
    const detail = await findBy(view, () => {
      const link = view.root.querySelector('a[aria-label="Xem chi tiết Quận 1"]')
      expect(link).not.toBeNull()
      return link
    })
    expect(detail?.getAttribute('href')).toBe('/operations/branches/Q1')
    expect(view.root.querySelector('a[aria-label="Xem chi tiết Quận 2"]')?.getAttribute('href')).toBe('/operations/branches/Q2')
  })
})

describe('branch settings', () => {
  const menu = (router: ConnectRouter) => {
    router.service(MenuService, {
      getMenu: () => ({ categories: [], items: [] }),
      getBranchMenu: () => ({ menu: { categories: [] } }),
    })
  }

  it('are offered with branches.manage at Global', async () => {
    const view = await app('/operations/branches/Q1', [global(P.branchesRead), global(P.menuRead), global(P.branchesManage)], menu)
    await findBy(view, () => {
      expect(hasText(view.root, 'Trạng thái hoạt động')).toBe(true)
    })
    expect(hasText(view.root, 'Ngừng hoạt động')).toBe(true)
  })

  it('are not offered to a branch manager', async () => {
    const view = await app('/operations/branches/Q1', at('b-1', [P.branchesRead, P.menuRead, P.branchMenuManage]), menu)
    await findBy(view, () => {
      expect(hasText(view.root, 'Thực đơn tại chi nhánh')).toBe(true)
    })
    expect(hasText(view.root, 'Trạng thái hoạt động')).toBe(false)
  })
})

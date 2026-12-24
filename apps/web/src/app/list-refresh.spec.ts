import { BreakpointObserver } from '@angular/cdk/layout'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import type { DescService } from '@bufbuild/protobuf'
import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect'
import { LeadService } from '@vietstar/api-client/catalog/leads'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { UserService } from '@vietstar/api-client/identity/users'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { of } from 'rxjs'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderStaff } from '../testing/operations-menu'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  tableByCaption,
  whileHeld,
} from '../testing/render-app'
import { P, type PermissionCode } from './core/identity/permissions'
import { QueryClient } from './core/query/query-client'

// The staff lists while they load again (issue #118): the same list keeps its rows, its filters and the focus, and says
// that it is being updated or that it is old; other criteria keep the headers and the filters but none of the rows.

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  // A screen where the leads are a table.
  vi.spyOn(BreakpointObserver.prototype, 'observe').mockReturnValue(of({ matches: false, breakpoints: {} }))
})
afterEach(() => {
  vi.restoreAllMocks()
})

/** What the list answers next: a row naming its load, after `hold`, or `fail`. */
interface Answers {
  loads: number
  hold?: Promise<void>
  fail?: Code
}

interface List {
  name: string
  service: DescService
  url: string
  /** The same list with other criteria. */
  other: string
  permissions: PermissionCode[]
  table: string
  /** The filter that has the focus meanwhile. */
  field: string
  serve: (router: ConnectRouter, row: () => Promise<string>) => void
}

const LISTS: List[] = [
  {
    name: 'users',
    service: UserService,
    url: '/admin/users',
    other: '/admin/users?q=an',
    permissions: [P.usersRead],
    table: 'Người dùng',
    field: 'Tìm người dùng',
    serve: (router, row) =>
      router.service(UserService, {
        listUsers: async () => {
          const displayName = await row()
          return { users: [{ id: 'u-1', username: 'an', displayName }] }
        },
      }),
  },
  {
    name: 'audit',
    service: AuditService,
    url: '/admin/audit',
    other: '/admin/audit?sort=occurred_at',
    permissions: [P.auditRead],
    table: 'Nhật ký kiểm tra',
    field: 'Hành động',
    serve: (router, row) =>
      router.service(AuditService, {
        listAuditRecords: async () => {
          const actorName = await row()
          return { records: [{ id: 'a-1', actorId: 'u-1', actorName }] }
        },
      }),
  },
  {
    name: 'leads',
    service: LeadService,
    url: '/admin/leads',
    other: '/admin/leads?contacted=no',
    permissions: [P.leadsRead],
    table: 'Khách để lại số',
    field: 'Zalo',
    serve: (router, row) =>
      router.service(LeadService, {
        listLeads: async () => {
          const name = await row()
          return { leads: [{ id: 'l-1', name, phone: '0900000000', version: 1n }] }
        },
      }),
  },
  {
    name: 'stock',
    service: InventoryService,
    url: '/operations/stock?branch=Q1',
    other: '/operations/stock?branch=Q1&type=receipt',
    permissions: [P.branchesRead, P.stockRead],
    table: 'Lịch sử kho',
    field: 'Loại',
    serve: (router, row) =>
      router.service(InventoryService, {
        listStockBalances: () => ({ balances: [{ ingredientId: 'g-1', ingredientName: 'Cà phê', baseUnit: BaseUnit.GRAM }] }),
        listStockMovements: async () => {
          const reference = await row()
          return { movements: [{ id: 'm-1', ingredientId: 'g-1', type: StockMovementType.RECEIPT, reference }] }
        },
      }),
  },
]

async function open(list: List) {
  const answers: Answers = { loads: 0 }
  const app = await renderStaff(list.url, { global: list.permissions }, (router) => {
    list.serve(router, async () => {
      const load = ++answers.loads
      const { fail } = answers
      await answers.hold
      if (fail !== undefined) throw new ConnectError('refused', fail)
      return `Lần ${String(load)}`
    })
  })
  const shows = (load: number) => hasText(app.root, `Lần ${String(load)}`)
  await findBy(app, () => {
    expect(shows(1)).toBe(true)
  })
  const field = fieldByLabel(app.root, list.field)
  field.focus()
  const reload = () => {
    TestBed.inject(QueryClient).invalidate(list.service)
  }
  return { app, answers, shows, field, reload, header: () => tableByCaption(app.root, list.table).tHead }
}

describe.each(LISTS)('the $name list', (list) => {
  it('keeps its rows, filters and focus while the same rows load again', async () => {
    const { app, answers, shows, field, reload, header } = await open(list)
    const before = header()
    const held = gate()
    answers.hold = held.promise
    reload()
    await whileHeld(app, () => {
      expect(answers.loads).toBe(2)
      expect(byText(app.root, '[role="status"]', 'Đang cập nhật…')).toBeTruthy()
    })
    expect([shows(1), header(), document.activeElement]).toEqual([true, before, field])
    expect(app.root.querySelector('vs-loading-frame, .vs-skeleton')).toBeNull()
    held.open()
    await findBy(app, () => {
      expect([shows(2), shows(1), hasText(app.root, 'Đang cập nhật…')]).toEqual([true, false, false])
    })
    expect([header(), document.activeElement, answers.loads]).toEqual([before, field, 2])
  })

  it('says that its rows are old when they cannot be loaded again, until a retry replaces them', async () => {
    const { app, answers, shows, reload } = await open(list)
    answers.fail = Code.Internal
    reload()
    const notice = await findBy(app, () => byText(app.root, 'vs-outdated-notice', /Chưa cập nhật được/))
    expect([shows(1), answers.loads]).toEqual([true, 2])
    answers.fail = undefined
    const retry = byText(notice, 'button', 'Thử lại')
    retry.focus()
    await click(app, retry)
    await findBy(app, () => {
      expect([shows(3), app.root.querySelector('vs-outdated-notice')]).toEqual([true, null])
    })
    expect(answers.loads).toBe(3)
    // The button is gone; the focus stays with the list.
    expect(document.activeElement?.tagName).toBe('VS-QUERY-STATE')
  })

  it('shows none of its rows once the server refuses them', async () => {
    const { app, answers, shows, reload } = await open(list)
    answers.fail = Code.PermissionDenied
    reload()
    await findBy(app, () => {
      expect([shows(1), app.root.querySelector('vs-outdated-notice')]).toEqual([false, null])
    })
  })

  it('keeps the headers and the filters, but no row, while other criteria load', async () => {
    const { app, answers, shows, field, header } = await open(list)
    const before = header()
    const held = gate()
    answers.hold = held.promise
    void TestBed.inject(Router).navigateByUrl(list.other)
    await whileHeld(app, () => {
      expect(answers.loads).toBe(2)
      expect(app.root.querySelector('vs-loading-frame')).not.toBeNull()
    })
    expect([shows(1), header(), document.activeElement]).toEqual([false, before, field])
    expect(app.root.querySelector('vs-empty-state')?.textContent).not.toMatch(/Không|Chưa/)
    held.open()
    await findBy(app, () => {
      expect(shows(2)).toBe(true)
    })
    expect([header(), document.activeElement, answers.loads]).toEqual([before, field, 2])
  })
})

import { Location } from '@angular/common'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { EffectivePermissionSchema, ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import {
  type ListOperationalAuditRequest,
  type ListOperationalAuditResponseSchema,
  OperationalAuditService,
  type OperationalAuditRecordSchema,
} from '@vietstar/api-client/operations/audit'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  click,
  currentUser,
  fieldByLabel,
  findBy,
  gate,
  HELD_WAIT,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
  type,
} from '../../../../testing/render-app'
import { choose } from '../../../../testing/operations-menu'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const Q3 = { ...Q1, id: 'b-3', code: 'Q3', name: 'Quận 3' }
const ITEM = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee01'
const LINE = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee02'
const ORDER = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee03'
const ACTOR = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee04'
const GONE = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee05'

const RECORDS: MessageInitShape<typeof OperationalAuditRecordSchema>[] = [
  {
    id: 'r-1',
    action: 'operations.order_line.added',
    resourceType: 'operations.order_line',
    resourceId: LINE,
    branchId: 'b-1',
    actorId: ACTOR,
    actorName: 'Nguyễn Lan',
    outcome: 'succeeded',
    detailJson: JSON.stringify({ orderId: ORDER, variantId: GONE, quantity: 2, unitPrice: 29000 }),
  },
  {
    id: 'r-2',
    action: 'operations.branch.updated',
    resourceType: 'operations.branch',
    resourceId: 'b-1',
    branchId: 'b-1',
    actorId: ACTOR,
    outcome: 'refused',
    note: 'Đổi tên theo biển hiệu mới',
    detailJson: JSON.stringify({ name: { before: 'Quận 1', after: 'Quận Nhất' } }),
  },
  { id: 'r-3', action: 'operations.menu_item.created', resourceType: 'operations.menu_item', resourceId: ITEM, branchId: '', actorId: '' },
  { id: 'r-4', action: 'operations.future.thing', resourceType: 'operations.future', resourceId: GONE, branchId: GONE, actorId: '' },
]
const NAMES = { [LINE]: 'Cà phê sữa · M', [ORDER]: 'Q1-0007', [ITEM]: 'Cà phê sữa', 'b-1': 'Q1 · Quận 1' }

type CurrentUserShape = ReturnType<typeof currentUser>

interface Backend {
  user?: () => CurrentUserShape
  listBranches?: () => Promise<{ branches: (typeof Q1)[] }>
}

type Answer = (request: ListOperationalAuditRequest) => Promise<MessageInitShape<typeof ListOperationalAuditResponseSchema>>
const answered: Answer = () => Promise.resolve({ records: RECORDS, names: NAMES })

async function auditPage(path = '/operations/audit', { user, listBranches }: Backend = {}, answer: Answer = answered) {
  const requests: ListOperationalAuditRequest[] = []
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: user ?? (() => currentUser([P.branchesRead, P.operationsAuditRead])) })
    router.service(BranchService, { listBranches: listBranches ?? (() => ({ branches: [Q1, Q3] })) })
    router.service(OperationalAuditService, {
      listOperationalAudit: (request) => {
        requests.push(request)
        return answer(request)
      },
    })
  })
  return { app, requests }
}

async function rowsOf(path?: string) {
  const { app, requests } = await auditPage(path)
  const table = await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
  await findBy(app, () => {
    expect(texts(table, 'tbody tr').filter(Boolean)).toHaveLength(RECORDS.length)
  })
  const rows = [...table.querySelectorAll<HTMLTableRowElement>('tbody tr')].filter((row) => row.textContent.trim())
  return { app, requests, table, cells: rows.map((row) => texts(row, 'td')) }
}

describe('OperationalAuditPage', () => {
  it('shows what happened by name, never an identifier or a recorded code', async () => {
    const { table, cells } = await rowsOf()
    const [line, branch, item, unknown] = cells
    // The line added: its item, the order by number, and a size that is no longer found.
    expect(line?.[1]).toBe('Thêm món vào đơnCà phê sữa · M')
    expect(line?.[2]).toBe('Q1 · Quận 1')
    expect(line?.[3]).toBe('Nguyễn Lan')
    expect(line?.[4]).toBe('Đơn: Q1-0007; Cỡ món: Không tìm thấy; Số lượng: 2; Đơn giá: 29.000 ₫')
    // A branch's own record names it in the branch column only; a refused one says so and keeps its note.
    expect(branch?.[1]).toBe('Sửa chi nhánhBị từ chối')
    expect(branch?.[3]).toBe('Không rõ người dùng')
    expect(branch?.[4]).toBe('Tên: Quận 1 → Quận Nhất; Ghi chú: Đổi tên theo biển hiệu mới')
    // Company data has no branch and the system no actor.
    expect(item?.slice(1, 4)).toEqual(['Tạo mónCà phê sữa', 'Dữ liệu chung', 'Hệ thống'])
    // An action and a branch this screen does not know.
    expect(unknown?.slice(1, 3)).toEqual(['Hành động khác', 'Không rõ chi nhánh'])
    for (const hidden of ['operations.', 'c0ffee', 'b-1']) {
      expect(hasText(table, hidden)).toBe(false)
    }
  })

  it('opens a record to its whole detail, the object named once, and closes it again', async () => {
    const group = {
      id: 'r-5',
      action: 'operations.modifier_group.created',
      resourceType: 'operations.modifier_group',
      resourceId: ITEM,
      actorId: ACTOR,
      actorName: 'Nguyễn Lan',
      outcome: 'succeeded',
      note: 'Theo thực đơn mới',
      detailJson: JSON.stringify({ name: 'Cà phê sữa', minSelected: 0, maxSelected: 2, modifiers: 0 }),
    }
    const { app } = await auditPage('/operations/audit', {}, () =>
      Promise.resolve({ records: [group, { ...group, id: 'r-6', note: '', detailJson: '' }], names: NAMES }),
    )
    const table = await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
    const [toggle, nothingMore] = table.querySelectorAll<HTMLButtonElement>('tbody button')
    if (!toggle || !nothingMore) throw new Error('no buttons')
    expect([toggle.getAttribute('aria-label'), toggle.textContent.trim()]).toEqual(['Chi tiết: Tạo nhóm tùy chọn, Cà phê sữa', 'Chi tiết'])
    const detail = () => texts(table, 'tbody td:nth-child(5)').find(Boolean)
    expect(detail()).toBe('Chọn nhiều nhất: 2; Ghi chú: Theo thực đơn mới')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(table.querySelectorAll('.line-clamp-1')).toHaveLength(2)

    await click(app, toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(texts(table, 'dt')).toEqual(['Chọn ít nhất', 'Chọn nhiều nhất', 'Số tùy chọn', 'Ghi chú'])
    expect(texts(table, 'dd')).toEqual(['0', '2', '0', 'Theo thực đơn mới'])
    expect(table.querySelectorAll('.line-clamp-1')).toHaveLength(1)

    await click(app, toggle)
    expect(detail()).toBe('Chọn nhiều nhất: 2; Ghi chú: Theo thực đơn mới')

    // A record without details still opens to its whole names.
    await click(app, nothingMore)
    expect(table.querySelectorAll('.line-clamp-1')).toHaveLength(1)
    expect(hasText(table, 'Không có thông tin nào khác.')).toBe(true)
  })

  it('applies the filters in the address on the server', async () => {
    const { requests } = await rowsOf(
      '/operations/audit?branch=q1&action=operations.order_line.added&from=2026-12-01&to=2026-12-20&outcome=denied&q=them+mon+vao+don',
    )
    expect(requests.at(-1)).toMatchObject({
      branchId: 'b-1',
      action: 'operations.order_line.added',
      fromDate: '2026-12-01',
      toDate: '2026-12-20',
      outcome: 'denied',
      search: 'them mon vao don',
      searchActions: ['operations.order_line.added'],
    })
  })

  it.each([
    ['from=2026-12-21&to=2026-12-20', '“Từ ngày” phải trước hoặc trùng “Đến ngày”.'],
    ['from=2026-02-31', 'Ngày không hợp lệ. Hãy chọn lại ngày.'],
  ])('explains the period %s and asks nothing for it', async (query, problem) => {
    const { app, requests } = await auditPage(`/operations/audit?${query}`)
    await findBy(app, () => {
      expect(texts(app.root, '[role="alert"]')).toEqual([problem])
    })
    expect(requests).toEqual([])
  })

  /** A user who reads the audit at some branches only. */
  const atBranches =
    (...ids: string[]) =>
    (): CurrentUserShape => ({
      ...currentUser([]),
      permissions: [
        create(EffectivePermissionSchema, { code: P.branchesRead, scope: { kind: ScopeKind.GLOBAL } }),
        ...ids.map((resourceId) =>
          create(EffectivePermissionSchema, {
            code: P.operationsAuditRead,
            scope: { kind: ScopeKind.BRANCH, resourceType: 'branch', resourceId },
          }),
        ),
      ],
    })
  const branchesAsked = (requests: ListOperationalAuditRequest[]) => requests.map((request) => request.branchId)

  it.each([
    ['a code no branch has', 'Q9', undefined],
    ['a branch outside the user’s own', 'Q3', atBranches('b-1')],
    ['a malformed code', '%3Cscript%3E', undefined],
    ['a code longer than any', 'Q'.repeat(300), undefined],
  ])('asks nothing of the server for %s', async (_, code, user) => {
    const { app, requests } = await auditPage(`/operations/audit?branch=${code}`, { user })
    await findBy(app, () => {
      expect(hasText(app.root, 'Chi nhánh này không tồn tại hoặc bạn không được xem nhật ký')).toBe(true)
      expect((fieldByLabel(app.root, 'Chi nhánh') as HTMLSelectElement).selectedOptions[0]?.textContent.trim()).toBe(
        'Không tìm thấy chi nhánh',
      )
    })
    expect(requests).toEqual([])
  })

  it('asks once, for every branch the user reads, without a branch in the address', async () => {
    // A global administrator, a user at one branch and one at two.
    for (const [user, options] of [
      [undefined, 3],
      [atBranches('b-1'), 2],
      [atBranches('b-1', 'b-3'), 3],
    ] as const) {
      TestBed.resetTestingModule()
      const { app, requests } = await auditPage('/operations/audit', { user })
      await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
      expect(branchesAsked(requests)).toEqual([''])
      expect(texts(app.root, '#audit-branch option')).toHaveLength(options)
    }
  })

  it('waits for a slow branch lookup, then asks once for that branch', async () => {
    const held = gate()
    const asked: ListOperationalAuditRequest[] = []
    // The application is not stable while the lookup is held.
    const opening = auditPage(
      '/operations/audit?branch=Q1',
      {
        listBranches: async () => {
          await held.promise
          return { branches: [Q1, Q3] }
        },
      },
      (request) => {
        asked.push(request)
        return Promise.resolve({ records: RECORDS, names: NAMES })
      },
    )
    await vi.waitFor(() => {
      expect(hasText(document.body, 'Đang tìm chi nhánh…')).toBe(true)
    }, HELD_WAIT)
    expect(asked).toEqual([])
    held.open()
    const { app } = await opening
    await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
    expect(branchesAsked(asked)).toEqual(['b-1'])
  })

  it.each([
    [Code.PermissionDenied, 'Không có quyền truy cập'],
    [Code.Internal, 'Thử lại'],
  ])('shows why the branches could not be read (%i) and asks for no record', async (code, shown) => {
    const { app, requests } = await auditPage('/operations/audit?branch=Q1', {
      listBranches: () => Promise.reject(new ConnectError('simulated', code)),
    })
    await findBy(app, () => {
      expect(hasText(app.root, shown)).toBe(true)
    })
    expect(hasText(app.root, 'Không tìm thấy chi nhánh')).toBe(false)
    expect(requests).toEqual([])
  })

  it('asks for each branch chosen in turn, keeps the text typed, and goes back', async () => {
    const { app, requests } = await auditPage('/operations/audit?branch=Q1')
    TestBed.inject(Router).setUpLocationChangeListener()
    await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
    await type(app, fieldByLabel(app.root, 'Từ khóa'), 'lan')
    await choose(app, fieldByLabel(app.root, 'Chi nhánh'), 'Q3')
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-3', search: 'lan' })
    })
    await choose(app, fieldByLabel(app.root, 'Kết quả'), 'denied')
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-3', outcome: 'denied', search: 'lan' })
    })
    const location = TestBed.inject(Location)
    location.back()
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-3', outcome: '' })
    })
    location.back()
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-1', outcome: '', search: '' })
      expect((fieldByLabel(app.root, 'Chi nhánh') as HTMLSelectElement).value).toBe('Q1')
    })
    location.forward()
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-3', search: 'lan' })
    })
    // Every request named a branch.
    expect(branchesAsked(requests)).not.toContain('')
  })

  it('shows the records of the branch chosen last, whichever answer comes last', async () => {
    const first = gate()
    const opening = auditPage('/operations/audit?branch=Q1', {}, async (request) => {
      if (request.branchId === 'b-1') await first.promise
      return { records: [{ ...RECORDS[2], branchId: request.branchId }] }
    })
    // Another branch is chosen while the first one's records are on their way.
    const branch = await vi.waitFor(() => {
      const field = document.getElementById('audit-branch')
      if (!(field instanceof HTMLSelectElement) || field.options.length !== 3) throw new Error('the branches are not listed yet')
      return field
    }, HELD_WAIT)
    branch.value = 'Q3'
    branch.dispatchEvent(new Event('change'))
    const { app } = await opening
    const table = await findBy(app, () => tableByCaption(app.root, 'Nhật ký vận hành'))
    first.open()
    await app.stable()
    expect(texts(table, 'tbody td:nth-child(3)').filter(Boolean)).toEqual(['Q3 · Quận 3'])
  })
})

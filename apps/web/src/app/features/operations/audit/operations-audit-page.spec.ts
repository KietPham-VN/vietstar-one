import type { MessageInitShape } from '@bufbuild/protobuf'
import { AuthService } from '@vietstar/api-client/identity/auth'
import {
  type ListOperationalAuditRequest,
  OperationalAuditService,
  type OperationalAuditRecordSchema,
} from '@vietstar/api-client/operations/audit'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  currentUser,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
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

async function auditPage(path = '/operations/audit') {
  const requests: ListOperationalAuditRequest[] = []
  const app = await renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.branchesRead, P.operationsAuditRead]) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    router.service(OperationalAuditService, {
      listOperationalAudit: (request) => {
        requests.push(request)
        return { records: RECORDS, nextPageToken: '', names: NAMES }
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
    expect(line?.[4]).toBe('ĐơnQ1-0007Cỡ mónKhông tìm thấySố lượng2Đơn giá29.000 ₫')
    // A branch's own record names it in the branch column only; a refused one says so and keeps its note.
    expect(branch?.[1]).toBe('Sửa chi nhánhBị từ chối')
    expect(branch?.[3]).toBe('Không rõ người dùng')
    expect(branch?.[4]).toBe('TênQuận 1 → Quận NhấtĐổi tên theo biển hiệu mới')
    // Company data has no branch and the system no actor.
    expect(item?.slice(1, 4)).toEqual(['Tạo mónCà phê sữa', 'Dữ liệu chung', 'Hệ thống'])
    // An action and a branch this screen does not know.
    expect(unknown?.slice(1, 3)).toEqual(['Hành động khác', 'Không rõ chi nhánh'])
    for (const hidden of ['operations.', 'c0ffee', 'b-1']) {
      expect(hasText(table, hidden)).toBe(false)
    }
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

  it('asks nothing of the server for a branch the user cannot read', async () => {
    const { app, requests } = await auditPage('/operations/audit?branch=Q9&action=not-an-action')
    await findBy(app, () => {
      expect(hasText(app.root, 'Không tìm thấy chi nhánh')).toBe(true)
    })
    expect(requests.filter((request) => request.branchId !== '')).toEqual([])
  })
})

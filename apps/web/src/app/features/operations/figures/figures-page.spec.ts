import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { LineStatus } from '@vietstar/api-client/operations/orders'
import { type DailyFiguresSchema, ReportService } from '@vietstar/api-client/operations/reports'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  hasText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
  typeDay,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

beforeEach(() => {
  localStorage.clear()
})

type FiguresInit = MessageInitShape<typeof DailyFiguresSchema>
const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const at = (hour: number, minute: number) => timestampFromDate(new Date(2026, 11, 20, hour, minute))

const BUSY: FiguresInit = {
  ordersBooked: 2,
  bookedValueVnd: 116_000n,
  grossSalesVnd: 58_000n,
  cashCollectionsVnd: 87_000n,
  prepaymentsNotServedVnd: 29_000n,
  unpaidServedSalesVnd: 0n,
  expectedDrawerCashVnd: 587_000n,
  bookings: [
    { orderId: 'o-1', number: 7n, ticket: 3, totalVnd: 58_000n, createdAt: at(7, 42) },
    { orderId: 'o-2', number: 8n, ticket: 4, totalVnd: 58_000n, createdAt: at(8, 5) },
  ],
  servedLines: [
    {
      lineId: 'l-1',
      orderNumber: 7n,
      itemName: 'Cà phê sữa đá',
      variantName: 'M',
      quantity: 2,
      amountVnd: 58_000n,
      status: LineStatus.SERVED,
    },
  ],
  collections: [
    { paymentId: 'p-1', orderNumber: 7n, method: 'cash', amountVnd: 58_000n, succeededAt: at(7, 43) },
    { paymentId: 'p-2', orderNumber: 8n, method: 'cash', amountVnd: 29_000n, succeededAt: at(8, 6) },
  ],
  prepaidOpenLines: [
    { lineId: 'l-2', orderNumber: 8n, itemName: 'Trà đào', quantity: 1, amountVnd: 29_000n, status: LineStatus.PREPARING },
  ],
  drawerEntries: [
    { entryId: 'e-1', type: 'opening', amountVnd: 500_000n, recordedAt: at(6, 58) },
    { entryId: 'e-2', type: 'sale', amountVnd: 87_000n, recordedAt: at(8, 6) },
  ],
  stockBalances: [
    { ingredientId: 'g-1', ingredientName: 'Cà phê hạt', baseUnit: BaseUnit.GRAM, quantity: { milli: 1_840_000n }, negative: false },
    { ingredientId: 'g-2', ingredientName: 'Đá viên', baseUnit: BaseUnit.GRAM, quantity: { milli: -450_000n }, negative: true },
  ],
}

async function figuresPage(figures: FiguresInit) {
  const requests: object[] = []
  const app = await renderApp('/operations/figures?branch=Q1&date=2026-12-20', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser([P.branchesRead, P.reportsSales]) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    router.service(ReportService, {
      getDailyFigures: (request) => {
        requests.push(request)
        return { figures: { branchId: request.branchId, businessDate: request.businessDate, ...figures } }
      },
    })
  })
  await findBy(app, () => {
    expect(app.root.querySelector('vs-figure-flow')).not.toBeNull()
  })
  return { app, requests }
}

const figure = (root: ParentNode, name: string) => root.querySelector(`[data-figure="${name}"]`)?.textContent.trim()
const tabTitles = (root: ParentNode) => texts(root, '[role="tab"]')
/** The text of each data row; a horizontally scrolling table adds an empty measuring row first. */
const rows = (table: HTMLTableElement) => texts(table, 'tbody tr').filter(Boolean)

describe('FiguresPage', () => {
  it('leads with the four totals and compares the day on one scale', async () => {
    const { app, requests } = await figuresPage(BUSY)
    expect(requests).toMatchObject([{ branchId: 'b-1', businessDate: '2026-12-20' }])
    expect(hasText(app.root, 'Tổng quan ngày 20/12/2026')).toBe(true)
    expect(figure(app.root, 'gross-sales')).toBe('58.000')
    expect(figure(app.root, 'cash-collections')).toBe('87.000')
    expect(figure(app.root, 'orders-booked')).toBe('2')
    expect(figure(app.root, 'booked-value')).toBe('116.000')
    expect(figure(app.root, 'drawer')).toBe('587.000')
    expect(figure(app.root, 'prepayments')).toBe('29.000')
    expect(figure(app.root, 'unpaid-served')).toBe('0')

    const widths = [...app.root.querySelectorAll<HTMLElement>('[data-flow] .bg-primary')].map((bar) => bar.style.width)
    expect(widths).toEqual(['100%', '50%', '75%'])
    expect(hasText(app.root, 'Chưa có đơn, món giao hay lần thu tiền nào trong ngày.')).toBe(false)

    expect(hasText(app.root, 'Âm kho')).toBe(true)
    expect(hasText(app.root, '-450 g')).toBe(true)
  })

  it('lists the transactions behind each total in tabs, the drawer while a shift is open', async () => {
    const { app } = await figuresPage(BUSY)
    expect(tabTitles(app.root)).toEqual([
      'Đơn đã tạo (2)',
      'Món đã giao (1)',
      'Tiền thu (2)',
      'Đã thu, chưa giao (1)',
      'Đã giao, chưa thu (0)',
      'Két tiền (2)',
    ])
    expect(rows(tableByCaption(app.root, 'Các đơn đã tạo'))[0]).toContain('Q1-0007')

    await click(app, byText(app.root, '[role="tab"]', 'Tiền thu (2)'))
    const collections = await findBy(app, () => tableByCaption(app.root, 'Các lần thu tiền'))
    expect(rows(collections)).toEqual([expect.stringContaining('Tiền mặt'), expect.stringContaining('29.000')])

    await click(app, byText(app.root, '[role="tab"]', 'Món đã giao (1)'))
    const served = await findBy(app, () => tableByCaption(app.root, 'Các món đã giao'))
    // Order lines carry no time of their own: no time column.
    expect(texts(served, 'thead th')).toEqual(['Đơn', 'Nội dung', 'Số tiền (VND)'])

    await click(app, byText(app.root, '[role="tab"]', 'Đã thu, chưa giao (1)'))
    expect(rows(await findBy(app, () => tableByCaption(app.root, 'Món đã thu tiền, chưa giao')))).toEqual([
      expect.stringContaining('Trà đào'),
    ])

    await click(app, byText(app.root, '[role="tab"]', 'Két tiền (2)'))
    const drawer = await findBy(app, () => tableByCaption(app.root, 'Các khoản trong két'))
    expect(rows(drawer)).toEqual([expect.stringContaining('Tiền đầu ca'), expect.stringContaining('Bán hàng tiền mặt')])

    await click(app, byText(app.root, '[role="tab"]', 'Đã giao, chưa thu (0)'))
    await findBy(app, () => {
      expect(hasText(app.root.querySelector('[data-figure-lines="unpaid"]') ?? app.root, 'Không có giao dịch.')).toBe(true)
    })
  })

  it('says when nothing happened, without a drawer or stock', async () => {
    const { app } = await figuresPage({})
    expect(app.root.querySelectorAll('[data-flow] .bg-primary')).toHaveLength(0)
    expect(hasText(app.root, 'Chưa có đơn, món giao hay lần thu tiền nào trong ngày.')).toBe(true)
    expect(hasText(app.root, 'Không có ca đang mở')).toBe(true)
    expect(figure(app.root, 'drawer')).toBeUndefined()
    expect(tabTitles(app.root)).not.toContain('Két tiền (0)')
    expect(hasText(app.root, 'Chi nhánh chưa có tồn kho')).toBe(true)
  })

  it('asks for another business date through the address', async () => {
    const { app, requests } = await figuresPage(BUSY)
    await typeDay(app, fieldByLabel(app.root, 'Ngày kinh doanh'), '19/12/2026')
    await findBy(app, () => {
      expect(requests.at(-1)).toMatchObject({ branchId: 'b-1', businessDate: '2026-12-19' })
    })
    expect(hasText(app.root, 'Tổng quan ngày 19/12/2026')).toBe(true)
  })

  it('does not call a day of zero-priced orders empty', async () => {
    const { app } = await figuresPage({
      ordersBooked: 1,
      bookings: [{ orderId: 'o-1', number: 1n, ticket: 1, totalVnd: 0n, createdAt: at(9, 0) }],
    })
    expect(figure(app.root, 'orders-booked')).toBe('1')
    expect(hasText(app.root, 'Chưa có đơn, món giao hay lần thu tiền nào trong ngày.')).toBe(false)
  })
})

import type { MessageInitShape } from '@bufbuild/protobuf'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { LineStatus } from '@vietstar/api-client/operations/orders'
import { type DailyFiguresSchema, ReportService } from '@vietstar/api-client/operations/reports'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  HELD_WAIT,
  openHeld,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  tableByCaption,
  texts,
  typeDay,
  waiting,
  whileHeld,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

beforeEach(() => {
  localStorage.clear()
})

type FiguresInit = MessageInitShape<typeof DailyFiguresSchema>
const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
/** A time of 20/12/2026 at the branch (UTC+07:00), whatever the time zone the tests run in. */
const at = (hour: number, minute: number) => timestampFromDate(new Date(Date.UTC(2026, 11, 20, hour - 7, minute)))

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
const daySection = (root: ParentNode) => root.querySelector('[aria-labelledby="figures-day"]') ?? document.createElement('p')
const nowSection = (root: ParentNode) => root.querySelector('[aria-labelledby="figures-now"]') ?? document.createElement('p')
const tabTitles = (root: ParentNode) => texts(root, '[role="tab"]')
/** The text of each data row; a horizontally scrolling table adds an empty measuring row first. */
const rows = (table: HTMLTableElement) => texts(table, 'tbody tr').filter(Boolean)

describe('FiguresPage', () => {
  it('leads with the three totals of the day and compares them on one scale', async () => {
    const { app, requests } = await figuresPage(BUSY)
    expect(requests).toMatchObject([{ branchId: 'b-1', businessDate: '2026-12-20' }])
    expect(hasText(app.root, 'Kết quả ngày 20/12/2026')).toBe(true)
    expect(figure(app.root, 'gross-sales')).toBe('58.000')
    expect(figure(app.root, 'cash-collections')).toBe('87.000')
    expect(figure(app.root, 'orders-booked')).toBe('2')
    expect(figure(app.root, 'booked-value')).toBe('116.000')
    expect(hasText(daySection(app.root), 'Quận 1 (Q1)')).toBe(true)
    // What is as of now sits outside the dated section, with the shift's start in the branch's time.
    const now = nowSection(app.root)
    for (const live of ['drawer', 'prepayments', 'unpaid-served']) {
      expect(figure(daySection(app.root), live)).toBeUndefined()
      expect(figure(now, live)).toBeDefined()
    }
    expect(hasText(now, 'Hiện tại')).toBe(true)
    expect(hasText(now, 'Ca mở 20/12/2026 06:58')).toBe(true)
    expect(hasText(now, 'Tồn kho hiện tại')).toBe(true)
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
    expect(hasText(nowSection(app.root), 'Chưa mở ca')).toBe(true)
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
    expect(hasText(app.root, 'Kết quả ngày 19/12/2026')).toBe(true)
  })

  it('keeps an empty drawer apart from no open shift, and yesterday apart from now', async () => {
    const { app } = await figuresPage({
      expectedDrawerCashVnd: 0n,
      // 21:15 on 19/12 at the branch.
      drawerEntries: [{ entryId: 'e-1', type: 'opening', amountVnd: 0n, recordedAt: at(-3, 15) }],
    })
    expect(figure(nowSection(app.root), 'drawer')).toBe('0')
    expect(hasText(app.root, 'Chưa mở ca')).toBe(false)
    expect(hasText(nowSection(app.root), 'Ca mở 19/12/2026 21:15')).toBe(true)
  })

  it('ignores the late answer of the branch it left', async () => {
    const slow = gate()
    const app = await renderApp('/operations/figures?branch=Q1&date=2026-12-20', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.branchesRead, P.reportsSales]) })
      router.service(BranchService, { listBranches: () => ({ branches: [Q1, { ...Q1, id: 'b-2', code: 'Q2', name: 'Quận 2' }] }) })
      router.service(ReportService, {
        getDailyFigures: async (request) => {
          const first = request.branchId === 'b-1'
          if (first && request.businessDate === '2026-12-19') await slow.promise
          return {
            figures: { branchId: request.branchId, businessDate: request.businessDate, expectedDrawerCashVnd: first ? 111n : 222n },
          }
        },
      })
    })
    await findBy(app, () => {
      expect(figure(app.root, 'drawer')).toBe('111')
    })
    const router = TestBed.inject(Router)
    void router.navigateByUrl('/operations/figures?branch=Q1&date=2026-12-19')
    // While the answer is held nothing of the other day stays on screen.
    await vi.waitFor(() => {
      app.harness.fixture.detectChanges()
      expect(figure(app.root, 'drawer')).toBeUndefined()
    }, HELD_WAIT)
    void router.navigateByUrl('/operations/figures?branch=Q2&date=2026-12-20')
    await vi.waitFor(() => {
      app.harness.fixture.detectChanges()
      expect(figure(app.root, 'drawer')).toBe('222')
    }, HELD_WAIT)
    slow.open()
    await app.stable()
    expect(figure(app.root, 'drawer')).toBe('222')
    expect(hasText(daySection(app.root), 'Quận 2 (Q2)')).toBe(true)
  })

  it('waits for the branches and the figures in one report, without a value before the server gives it', async () => {
    const held = { branches: gate(), figures: gate() }
    let failing = true
    const calls: string[] = []
    const app = await renderApp('/dashboard', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([P.branchesRead, P.reportsSales]) })
      router.service(BranchService, {
        listBranches: async () => {
          calls.push('branches')
          await held.branches.promise
          return { branches: [Q1] }
        },
      })
      router.service(ReportService, {
        getDailyFigures: async (request) => {
          calls.push('figures')
          await held.figures.promise
          if (failing) throw new ConnectError('internal', Code.Internal)
          return { figures: { branchId: request.branchId, businessDate: request.businessDate, ...BUSY } }
        },
      })
    })
    await openHeld(app, '/operations/figures?date=2026-12-20', waiting(app))
    const branch = fieldByLabel(app.root, 'Chi nhánh') as HTMLSelectElement
    const day = fieldByLabel(app.root, 'Ngày kinh doanh') as HTMLInputElement
    expect([branch.disabled, day.disabled, day.value]).toEqual([true, false, '20/12/2026'])
    const report = app.root.querySelector('vs-loading-frame vs-figure-report')
    if (!report) throw new Error('no placeholder report')
    // The labels of the loaded report, no amount, no bar and nothing to press.
    expect(texts(report, 'dt')).toHaveLength(6)
    expect(report.querySelectorAll('[data-figure], .bg-primary, button, a, [role="tab"]')).toHaveLength(0)
    expect(report.textContent.replace('20/12/2026', '')).not.toMatch(/\d/)

    // One wait: the same placeholders stay while the figures follow the branches.
    held.branches.open()
    await whileHeld(app, () => {
      expect(calls).toEqual(['branches', 'figures'])
      expect([branch.disabled, branch.value]).toEqual([false, 'Q1'])
    })
    expect(app.root.contains(report)).toBe(true)

    // A failure is said so, under the same controls, and asks only for the figures again.
    held.figures.open()
    const retry = await findBy(app, () => byText(app.root, 'button', 'Thử lại'))
    expect(fieldByLabel(app.root, 'Chi nhánh')).toBe(branch)
    failing = false
    await click(app, retry)
    await findBy(app, () => {
      expect(figure(app.root, 'gross-sales')).toBe('58.000')
    })
    expect(calls).toEqual(['branches', 'figures', 'figures'])
    expect(fieldByLabel(app.root, 'Ngày kinh doanh')).toBe(day)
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

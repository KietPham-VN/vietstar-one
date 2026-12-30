import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { Code } from '@connectrpc/connect'
import { LineStatus, type ListOrdersRequest, OrderService, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { held, refused, renderStaff } from '../../../testing/operations-menu'
import {
  byText,
  click,
  findBy,
  hasText,
  HELD_WAIT,
  PRELOAD_TIMEOUT_MS,
  preloadApp,
  type RenderedApp,
  texts,
  typeDay,
} from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'
import { QueryClient } from '../../core/query/query-client'
import { businessDate } from '../../core/operations/values'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const READER = [P.branchesRead, P.ordersRead]
const CASHIER = [...READER, P.menuRead, P.shiftsRead, P.ordersCreate]
const TODAY = businessDate('Asia/Ho_Chi_Minh')

const order = (number: number, paid: boolean, served: boolean, modifiers: readonly string[] = []) => ({
  id: `o-${number}`,
  branchId: 'b-1',
  number: BigInt(number),
  ticket: number,
  businessDate: '2026-12-20',
  paymentStatus: paid ? PaymentStatus.PAID : PaymentStatus.UNPAID,
  fulfillmentStatus: served ? LineStatus.SERVED : LineStatus.CREATED,
  totalVnd: 58_000n,
  // 09:41 in Ho Chi Minh City.
  createdAt: timestampFromDate(new Date('2026-12-20T02:41:00Z')),
  version: 2n,
  lines: [
    {
      id: `l-${number}`,
      lineNo: 1,
      itemName: 'Cà phê sữa',
      variantName: 'M',
      quantity: 2,
      amountVnd: 58_000n,
      modifiers: modifiers.map((name) => ({ name })),
    },
  ],
})

/** The history at `url` for a user holding `codes`, answering each page asked for from `pages`. */
async function history(url: string, codes: readonly (typeof CASHIER)[number][], pages: ReturnType<typeof order>[][] = [[]]) {
  const requests: ListOrdersRequest[] = []
  const app = await renderStaff(url, { global: codes }, (router) => {
    router.service(OrderService, {
      listOrders: (request) => {
        requests.push(request)
        const index = request.pageToken === '' ? 0 : Number(request.pageToken)
        return { orders: pages[index] ?? [], nextPageToken: index < pages.length - 1 ? String(index + 1) : '' }
      },
    })
  })
  await findBy(app, () => byText(app.root, 'button', 'Làm mới'))
  return { app, requests }
}

function dateField(app: RenderedApp): HTMLInputElement {
  const field = app.root.querySelector<HTMLInputElement>('#history-date')
  if (!field) throw new Error('no date field')
  return field
}

const rows = (app: RenderedApp) => texts(app.root, 'ul[aria-label="Đơn hàng"] > li')
const last = (requests: ListOrdersRequest[]) => requests.at(-1)

describe('the POS order history', () => {
  it('lists today’s orders with both statuses, and an order served before payment is still there', async () => {
    const { app, requests } = await history('/pos/Q1/orders', CASHIER, [[order(2, false, true), order(1, true, true)]])
    await findBy(app, () => {
      expect(rows(app)).toHaveLength(2)
    })
    expect(last(requests)).toMatchObject({ branchId: 'b-1', businessDate: TODAY, paymentStatus: PaymentStatus.UNSPECIFIED, pageSize: 25 })
    const [owed, done] = rows(app)
    for (const text of ['Vé 2', 'Q1-0002', '2 × Cà phê sữa · M', '09:41', 'Chưa thanh toán', 'Đã giao khách', '58.000']) {
      expect(owed).toContain(text)
    }
    // As everywhere at the counter, an amount has no sign of its own.
    expect(owed).not.toContain('58.000 đ')
    expect(done).toContain('Đã thanh toán')
    // The order opens at the counter, where its payment is collected.
    const open = byText(app.root, 'a', 'Mở đơn vé 2, Q1-0002')
    expect(open.getAttribute('href')).toBe('/pos/Q1?order=o-2')
    expect(byText(app.root, 'a', 'Lịch sử đơn').getAttribute('aria-current')).toBe('page')
  })

  it('names the modifiers of a line, and adds nothing to a line without any', async () => {
    const { app } = await history('/pos/Q1/orders?date=all', READER, [
      [order(12, true, false, ['Ít đường', 'Trân châu']), order(11, true, false)],
    ])
    await findBy(app, () => {
      expect(rows(app)).toHaveLength(2)
    })
    expect(rows(app)[0]).toContain('2 × Cà phê sữa · M (Ít đường, Trân châu)')
    expect(rows(app)[1]).not.toContain('(')
  })

  it('asks the server for the filters and keeps them in the address', async () => {
    const { app, requests } = await history('/pos/Q1/orders', CASHIER, [[order(1, false, true)]])
    await click(app, byText(app.root, 'button', 'Chưa thanh toán'))
    await findBy(app, () => {
      expect(last(requests)).toMatchObject({ businessDate: TODAY, paymentStatus: PaymentStatus.UNPAID })
    })
    expect(byText(app.root, 'button', 'Chưa thanh toán').getAttribute('aria-pressed')).toBe('true')
    await click(app, byText(app.root, 'button', 'Mọi ngày'))
    await findBy(app, () => {
      expect(last(requests)).toMatchObject({ businessDate: '', paymentStatus: PaymentStatus.UNPAID })
    })
    // Every day is listed: the row names its date, and the date field is off.
    await findBy(app, () => {
      expect(rows(app)[0]).toContain('20/12/2026 09:41')
    })
    expect(dateField(app).disabled).toBe(true)
  })

  it('reads the filters from the address', async () => {
    const { app, requests } = await history('/pos/Q1/orders?date=2026-12-19&payment=paid', CASHIER)
    expect(last(requests)).toMatchObject({ businessDate: '2026-12-19', paymentStatus: PaymentStatus.PAID })
    // As every date of the application, whatever the language of the browser.
    expect(dateField(app).value).toBe('19/12/2026')
    expect(dateField(app).type).toBe('text')
    await findBy(app, () => {
      expect(hasText(app.root, 'Không có đơn đã thanh toán trong ngày 19/12/2026.')).toBe(true)
    })
    await click(app, byText(app.root, 'button', 'Xem tất cả đơn'))
    await findBy(app, () => {
      expect(last(requests)).toMatchObject({ businessDate: '', paymentStatus: PaymentStatus.UNSPECIFIED })
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Chi nhánh chưa có đơn nào.')).toBe(true)
    })
  })

  it('lists the day typed into the date field', async () => {
    const { app, requests } = await history('/pos/Q1/orders?date=2026-12-19', CASHIER)
    await typeDay(app, dateField(app), '05/12/2026')
    await findBy(app, () => {
      expect(last(requests)).toMatchObject({ businessDate: '2026-12-05' })
    })
    expect(dateField(app).value).toBe('05/12/2026')
  })

  it('treats a malformed date in the address as today', async () => {
    const { requests } = await history('/pos/Q1/orders?date=20-12-2026&payment=refunded', CASHIER)
    expect(last(requests)).toMatchObject({ businessDate: TODAY, paymentStatus: PaymentStatus.UNSPECIFIED })
  })

  it('treats a day that does not exist as today', async () => {
    const { requests } = await history('/pos/Q1/orders?date=2026-02-31', CASHIER)
    expect(last(requests)).toMatchObject({ businessDate: TODAY })
  })

  it('pages with the server’s cursor', async () => {
    const { app, requests } = await history('/pos/Q1/orders', CASHIER, [[order(2, false, false)], [order(1, true, true)]])
    await findBy(app, () => {
      expect(rows(app)[0]).toContain('Vé 2')
    })
    await click(app, byText(app.root, 'button', 'Sau'))
    await findBy(app, () => {
      expect(rows(app)[0]).toContain('Vé 1')
    })
    expect(last(requests)?.pageToken).toBe('1')
    expect(hasText(app.root, 'Trang 2')).toBe(true)
    expect((byText(app.root, 'button', 'Sau') as HTMLButtonElement).disabled).toBe(true)
    await click(app, byText(app.root, 'button', 'Trước'))
    expect(rows(app)[0]).toContain('Vé 2')
  })

  it('shows the history without the way to the counter to someone who cannot sell', async () => {
    const { app } = await history('/pos/Q1/orders', READER, [[order(1, false, true)]])
    await findBy(app, () => {
      expect(rows(app)).toHaveLength(1)
    })
    expect(app.root.querySelector('ul[aria-label="Đơn hàng"] a')).toBeNull()
    // One mode only: nothing to switch to.
    expect(app.root.querySelector('nav[aria-label="Chế độ quầy"]')).toBeNull()
  })

  it('says so at a branch whose orders the user may not read', async () => {
    const app = await renderStaff('/pos/Q1/orders', { global: [P.branchesRead], elsewhere: [P.ordersRead] }, () => undefined)
    await findBy(app, () => {
      expect(hasText(app.root, 'Không xem được đơn hàng tại chi nhánh này')).toBe(true)
    })
  })

  it('shows the error state and the unreachable banner when the server does not answer', async () => {
    const app = await renderStaff('/pos/Q1/orders', { global: CASHIER }, (router) => {
      router.service(OrderService, { listOrders: refused(Code.Unavailable) })
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Mất kết nối máy chủ.')).toBe(true)
    })
    expect(app.root.querySelector('ul[aria-label="Đơn hàng"]')).toBeNull()
  })

  it('shows the unreachable banner when a further page does not load, and clears it once it does', async () => {
    let down = true
    const second = held({ orders: [order(1, true, true)], nextPageToken: '' })
    const app = await renderStaff('/pos/Q1/orders', { global: CASHIER }, (router) => {
      router.service(OrderService, {
        listOrders: (request) => {
          if (request.pageToken === '') return { orders: [order(2, false, false)], nextPageToken: '1' }
          if (down) return refused(Code.Unavailable)()
          return second.answer()
        },
      })
    })
    // The page is asked for again before it is given up; without the wait between the attempts here.
    TestBed.inject(QueryClient).retryDelay = () => 0
    await click(app, await findBy(app, () => byText(app.root, 'button', 'Sau')))
    await findBy(app, () => {
      expect(hasText(app.root, 'Mất kết nối máy chủ.')).toBe(true)
    })
    expect(rows(app)[0]).toContain('Vé 2')
    down = false
    byText(app.root, 'button', 'Sau').click()
    // The retry is under way and unanswered: the banner stays.
    await vi.waitFor(() => {
      app.harness.detectChanges()
      expect(byText(app.root, 'button', 'Sau').getAttribute('aria-busy')).toBe('true')
    }, HELD_WAIT)
    expect(hasText(app.root, 'Mất kết nối máy chủ.')).toBe(true)
    second.release()
    await findBy(app, () => {
      expect(rows(app)[0]).toContain('Vé 1')
    })
    expect(hasText(app.root, 'Mất kết nối máy chủ.')).toBe(false)
  })

  it('offers selling only to someone who may open the selling page', async () => {
    // Creating orders without reading the menu or the shift: the selling page would refuse.
    const { app } = await history('/pos/Q1/orders', [...READER, P.ordersCreate], [[order(1, false, true)]])
    await findBy(app, () => {
      expect(rows(app)).toHaveLength(1)
    })
    expect(app.root.querySelector('ul[aria-label="Đơn hàng"] a')).toBeNull()
    expect(app.root.querySelector('nav[aria-label="Chế độ quầy"]')).toBeNull()
  })

  it('comes back from an order with the filters it had', async () => {
    const { app } = await history('/pos/Q1/orders?date=all&payment=unpaid', CASHIER, [[order(1, false, true)]])
    await findBy(app, () => {
      expect(byText(app.root, 'a', 'Lịch sử đơn').getAttribute('href')).toBe('/pos/Q1/orders?date=all&payment=unpaid')
    })
    await click(app, byText(app.root, 'button', 'Đã thanh toán'))
    await findBy(app, () => {
      expect(byText(app.root, 'a', 'Lịch sử đơn').getAttribute('href')).toBe('/pos/Q1/orders?date=all&payment=paid')
    })
  })

  it('asks for no orders while the branch is unknown', async () => {
    const requests: ListOrdersRequest[] = []
    const app = await renderStaff('/pos/Q9/orders', { global: CASHIER }, (router) => {
      router.service(OrderService, {
        listOrders: (request) => {
          requests.push(request)
          return { orders: [], nextPageToken: '' }
        },
      })
    })
    await findBy(app, () => {
      expect(hasText(app.root, 'Không xem được đơn hàng tại chi nhánh này')).toBe(true)
    })
    expect(requests).toHaveLength(0)
  })
})

describe('the POS branch chooser', () => {
  it('takes someone who only reads the orders of one branch to its history', async () => {
    const { app } = await history('/pos', READER)
    expect(app.root.querySelector('#history-date')).not.toBeNull()
    expect(TestBed.inject(Router).url).toBe('/pos/Q1/orders')
  })

  it('offers the history beside the other modes', async () => {
    const app = await renderStaff('/pos', { global: [...READER, P.ordersPrepare] }, () => undefined)
    const link = await findBy(app, () => byText(app.root, 'a', 'Lịch sử đơn tại Quận 1'))
    expect(link.getAttribute('href')).toBe('/pos/Q1/orders')
    expect(byText(app.root, 'a', 'Pha chế tại Quận 1').getAttribute('href')).toBe('/pos/Q1/preparation')
  })
})

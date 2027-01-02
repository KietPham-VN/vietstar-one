// The line being sent survives a reload, is recorded once, and never locks the counter (vietstar-one#270).
import { Location } from '@angular/common'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { OrderService } from '@vietstar/api-client/operations/orders'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { dialogNamed, held, part, recorder, refused, renderStaff } from '../../../testing/operations-menu'
import { allByText, byText, click, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, type RenderedApp } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'
import type { PendingSubmission } from './pending-submission'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const CASHIER = [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate, P.paymentsCollect]
const MENU = {
  menu: {
    branchId: 'b-1',
    categories: [
      {
        categoryId: 'c-1',
        name: 'Đồ uống',
        items: [{ itemId: 'i-1', name: 'Cà phê đen', variants: [{ variantId: 'v-1', name: 'M', priceVnd: 25_000n }] }],
      },
    ],
  },
}
const line = { id: 'l-1', lineNo: 1, variantId: 'v-1', itemName: 'Cà phê đen', variantName: 'M', quantity: 1, amountVnd: 25_000n }
const order = (version: bigint, lines: object[] = [], id = 'o-1') => ({
  order: { id, branchId: 'b-1', ticket: 7, version, totalVnd: 25_000n * BigInt(lines.length), lines },
})

const STORED: PendingSubmission = {
  v: 1,
  id: 'op-1',
  createdAt: Date.now(),
  userId: 'u-1',
  branchId: 'b-1',
  branchCode: 'Q1',
  shiftId: 's-1',
  orderId: 'o-1',
  lineKey: 'k-line',
  line: { variantId: 'v-1', quantity: 1, note: '', modifierIds: [] },
  label: '1 × Cà phê đen · M',
}
const store = (change: Partial<PendingSubmission> = {}) => {
  sessionStorage.setItem('vs.pos.pending', JSON.stringify({ ...STORED, ...change }))
}
const stored = () => {
  const value = sessionStorage.getItem('vs.pos.pending')
  return value === null ? undefined : (JSON.parse(value) as PendingSubmission)
}

interface Server {
  create?: () => object
  add?: () => object
  read?: () => object
}

async function counter(server: Server = {}, url = '/pos/Q1') {
  const { sent, answer } = recorder()
  const app = await renderStaff(url, { global: CASHIER }, (router) => {
    router.service(ShiftService, {
      getCurrentShift: () => ({ shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], version: 1n } }),
    })
    router.service(MenuService, { getBranchMenu: () => MENU })
    router.service(OrderService, {
      createOrder: answer('order', server.create ?? (() => order(1n))),
      addOrderLine: answer('line', server.add ?? (() => order(2n, [line]))),
      getOrder: answer('read', server.read ?? (() => order(2n, [line]))),
    })
  })
  await findBy(app, () => tile(app))
  return { app, sent: sent as { order?: { idempotencyKey: string }[]; line?: { idempotencyKey: string; orderId: string }[] } }
}

const tile = (app: RenderedApp) => byText(app.root, 'button', /^Cà phê đen · M/)
const newOrder = (app: RenderedApp) => byText(app.root, 'button', 'Đơn mới') as HTMLButtonElement
const notice = (app: RenderedApp) => app.root.querySelector<HTMLElement>('[data-testid="pending-notice"]')
const noticeShown = (app: RenderedApp) => part(app.root, '[data-testid="pending-notice"]')
const dialogs = () => document.querySelectorAll('[role="dialog"]')

async function addCoffee(app: RenderedApp) {
  await click(app, tile(app))
  const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
  const submit = byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê đen · M')
  await click(app, submit)
  return submit
}

const lost = refused(Code.Unavailable)

describe('a submission whose answer never came', () => {
  it.each([
    ['CreateOrder', { create: lost }, undefined],
    ['AddOrderLine', { add: lost }, 'o-1'],
  ] as const)('keeps both keys when %s is lost, and resends them after a reload', async (_stage, server, orderId) => {
    const first = await counter(server)
    await addCoffee(first.app)
    const record = await findBy(first.app, () => {
      expect(stored()).toBeDefined()
      expect(first.sent.order).toHaveLength(1)
      return stored()
    })
    expect([record?.orderId, record?.shiftId, record?.userId, record?.branchId]).toEqual([orderId, 's-1', 'u-1', 'b-1'])
    const firstLineKey = first.sent.line?.[0]?.idempotencyKey

    TestBed.resetTestingModule()
    for (const overlay of document.body.querySelectorAll('.cdk-overlay-container')) {
      overlay.remove()
    }
    const again = await counter()
    const banner = await findBy(again.app, () => noticeShown(again.app))
    expect(again.sent.line).toBeUndefined()
    await click(again.app, byText(banner, 'button', 'Gửi lại'))
    await findBy(again.app, () => {
      expect(notice(again.app)).toBeNull()
    })
    expect(again.sent.line?.[0]?.idempotencyKey).toBe(record?.lineKey)
    if (firstLineKey) expect(again.sent.line?.[0]?.idempotencyKey).toBe(firstLineKey)
    expect(again.sent.order?.[0]?.idempotencyKey).toBe(orderId ? undefined : record?.orderKey)
    expect(stored()).toBeUndefined()
    await findBy(again.app, () => {
      expect(hasText(again.app.root, 'Vé 7')).toBe(true)
    })
  })

  it('takes the unreachable banner away once it is resent', async () => {
    let dropped = false
    const { app } = await counter({
      add: () => {
        if (dropped) return order(2n, [line])
        dropped = true
        return lost()
      },
    })
    await addCoffee(app)
    const dialog = await findBy(app, () => dialogNamed(app, 'Cà phê đen'))
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Hủy'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Mất kết nối máy chủ')).toBe(true)
    })
    await click(app, byText(await findBy(app, () => noticeShown(app)), 'button', 'Gửi lại'))
    await findBy(app, () => {
      expect(notice(app)).toBeNull()
      expect(hasText(app.root, 'Mất kết nối máy chủ')).toBe(false)
    })
  })

  it('is recorded before each request, while it is still in flight', async () => {
    const creating = held(order(1n))
    const adding = held(order(2n, [line]))
    const { app, sent } = await counter({ create: creating.answer, add: adding.answer })
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.order).toHaveLength(1)
    })
    expect(stored()?.orderId).toBeUndefined()
    expect(stored()?.orderKey).toBe(sent.order?.[0]?.idempotencyKey)
    creating.release()
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
    })
    expect([stored()?.orderId, stored()?.lineKey]).toEqual(['o-1', sent.line?.[0]?.idempotencyKey])
    adding.release()
    await findBy(app, () => {
      expect(stored()).toBeUndefined()
    })
  })

  it('stops other lines, new orders and payment until it is answered', async () => {
    store()
    const { app, sent } = await counter({}, '/pos/Q1?order=o-1')
    await findBy(app, () => {
      expect(notice(app)).not.toBeNull()
      expect(hasText(app.root, 'Vé 7')).toBe(true)
    })
    await click(app, tile(app))
    expect(dialogs()).toHaveLength(0)
    expect(newOrder(app).disabled).toBe(true)
    expect((byText(app.root, 'button', /^Thu tiền/) as HTMLButtonElement).disabled).toBe(true)
    expect(sent.line).toBeUndefined()
  })

  it('sends one request for taps in a row and two for the same item added twice on purpose', async () => {
    const { app, sent } = await counter()
    const submit = await addCoffee(app)
    submit.click()
    await app.stable()
    expect(sent.line).toHaveLength(1)
    await findBy(app, () => {
      expect(dialogs()).toHaveLength(0)
    })
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.line).toHaveLength(2)
    })
    expect(sent.line?.[0]?.idempotencyKey).not.toBe(sent.line?.[1]?.idempotencyKey)
  })

  it('is cleared by a definitive refusal, which locks nothing', async () => {
    const { app } = await counter({ add: refused(Code.FailedPrecondition) })
    await addCoffee(app)
    await findBy(app, () => {
      expect(stored()).toBeUndefined()
    })
    expect(notice(app)).toBeNull()
    expect(newOrder(app).disabled).toBe(false)
  })

  it('is kept when the session ended, for the next sign-in', async () => {
    const { app } = await counter({ add: refused(Code.Unauthenticated) })
    await addCoffee(app)
    expect(stored()?.orderId).toBe('o-1')
  })

  it('refetches the order after a recovery, so a newer change from another device shows', async () => {
    store()
    let version = 2n
    const { app, sent } = await counter(
      { add: () => order(2n, [line]), read: () => order(version, version > 2n ? [line, { ...line, id: 'l-2', lineNo: 2 }] : [line]) },
      '/pos/Q1?order=o-1',
    )
    await findBy(app, () => {
      expect(hasText(app.root, 'Tổng cộng · 1 món')).toBe(true)
    })
    version = 3n
    await click(app, byText(notice(app) ?? app.root, 'button', 'Gửi lại'))
    await findBy(app, () => {
      expect(hasText(app.root, 'Tổng cộng · 2 món')).toBe(true)
    })
    expect(sent.line).toHaveLength(1)
  })
})

describe('a line the server refuses when sent again', () => {
  it('is said to be not added, until seen', async () => {
    store()
    const { app } = await counter({ add: refused(Code.FailedPrecondition) }, '/pos/Q1?order=o-1')
    await click(app, byText(await findBy(app, () => noticeShown(app)), 'button', 'Gửi lại'))
    await findBy(app, () => {
      expect(hasText(noticeShown(app), 'Chưa thêm được: 1 × Cà phê đen · M')).toBe(true)
    })
    expect(newOrder(app).disabled).toBe(false)
    await click(app, byText(noticeShown(app), 'button', 'Đã hiểu'))
    expect(notice(app)).toBeNull()
  })
})

describe('leaving the counter while a line is on its way', () => {
  it('finds the same request still running, with nothing to resend or discard', async () => {
    const adding = held(order(2n, [line]))
    const { app, sent } = await counter({ add: adding.answer })
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
    })
    await app.harness.navigateByUrl('/pos')
    await app.harness.navigateByUrl('/pos/Q1?order=o-1')
    await findBy(app, () => tile(app))
    expect(notice(app)).toBeNull()
    expect(newOrder(app).disabled).toBe(true)
    adding.release()
    await findBy(app, () => {
      expect(newOrder(app).disabled).toBe(false)
    })
    expect(sent.line).toHaveLength(1)
  })
})

describe('an answer that comes after the counter was left', () => {
  it('still says that the line was refused', async () => {
    let fail = (): void => undefined
    const add = () =>
      new Promise<object>((_, reject) => {
        fail = () => {
          reject(new ConnectError('refused', Code.FailedPrecondition))
        }
      })
    const { app, sent } = await counter({ add })
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
    })
    await app.harness.navigateByUrl('/pos')
    fail()
    await app.stable()
    await app.harness.navigateByUrl('/pos/Q1?order=o-1')
    await findBy(app, () => {
      expect(hasText(noticeShown(app), 'Chưa thêm được: 1 × Cà phê đen · M')).toBe(true)
    })
  })

  it('shows the line on the ticket reopened while it was on its way', async () => {
    const adding = held(order(2n, [line]))
    let lines: object[] = []
    const { app, sent } = await counter({ add: adding.answer, read: () => order(lines.length > 0 ? 2n : 1n, lines) }, '/pos/Q1?order=o-1')
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
    })
    await app.harness.navigateByUrl('/pos')
    await app.harness.navigateByUrl('/pos/Q1?order=o-1')
    await findBy(app, () => {
      expect(hasText(app.root, 'Tổng cộng · 0 món')).toBe(true)
    })
    lines = [line]
    adding.release()
    await findBy(app, () => {
      expect(hasText(app.root, 'Tổng cộng · 1 món')).toBe(true)
    })
  })

  it('records a resent line without bringing the cashier back', async () => {
    store()
    const adding = held(order(2n, [line]))
    const { app, sent } = await counter({ add: adding.answer }, '/pos/Q1?order=o-1')
    await click(app, byText(await findBy(app, () => noticeShown(app)), 'button', 'Gửi lại'))
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
    })
    await app.harness.navigateByUrl('/pos')
    adding.release()
    await findBy(app, () => {
      expect(stored()).toBeUndefined()
    })
    expect(TestBed.inject(Location).path()).not.toContain('order=')
  })
})

describe('a submission that cannot be sent again', () => {
  it.each([
    ['expired', { createdAt: Date.now() - 13 * 3_600_000 }, 'Đã quá 12 giờ'],
    ['another user', { userId: 'u-9' }, 'của người dùng khác'],
    ['another branch', { branchId: 'b-9', branchCode: 'Q9' }, 'ở chi nhánh Q9'],
    ['another shift', { shiftId: 's-9' }, 'Ca đã thay đổi'],
  ] as const)('%s: is never replayed, and can be set aside after checking', async (_name, change, reason) => {
    store(change)
    const { app, sent } = await counter()
    const banner = await findBy(app, () => {
      expect(hasText(notice(app) ?? app.root, reason)).toBe(true)
      return noticeShown(app)
    })
    expect(allByText(banner, 'button', 'Gửi lại')).toHaveLength(0)
    expect(hasText(banner, 'Cà phê đen')).toBe(!('userId' in change))
    await click(app, byText(banner, 'button', 'Bỏ lần thêm này'))
    const confirm = await findBy(app, () => dialogNamed(app, 'Bỏ lần thêm chưa xác nhận?', 'alertdialog'))
    await click(app, byText(confirm, 'button', 'Đã kiểm tra, bỏ'))
    await findBy(app, () => {
      expect(notice(app)).toBeNull()
    })
    expect([stored(), sent.line, newOrder(app).disabled]).toEqual([undefined, undefined, false])
  })

  it('stays, and offers no resend, when the server says the key was used for something else', async () => {
    store()
    const { app } = await counter({ add: refused(Code.AlreadyExists) }, '/pos/Q1?order=o-1')
    await click(app, byText(await findBy(app, () => noticeShown(app)), 'button', 'Gửi lại'))
    await findBy(app, () => {
      expect(hasText(notice(app) ?? app.root, 'với nội dung khác')).toBe(true)
    })
    expect(allByText(notice(app) ?? app.root, 'button', 'Gửi lại')).toHaveLength(0)
    expect(stored()).toBeDefined()
  })
})

describe('a tab storage that cannot be used', () => {
  it('still sells, and warns that a reload would lose the line when its answer is lost', async () => {
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    const { app, sent } = await counter({ add: lost })
    await addCoffee(app)
    await findBy(app, () => {
      expect(sent.line).toHaveLength(1)
      expect(hasText(notice(app) ?? app.root, 'đừng tải lại trang')).toBe(true)
    })
    full.mockRestore()
  })

  it('says an unreadable record has to be checked, without locking anything', async () => {
    sessionStorage.setItem('vs.pos.pending', '{')
    const { app } = await counter()
    const banner = await findBy(app, () => noticeShown(app))
    expect(hasText(banner, 'Không đọc được lần gửi dở')).toBe(true)
    await click(app, byText(banner, 'button', 'Đã hiểu'))
    expect(notice(app)).toBeNull()
  })
})

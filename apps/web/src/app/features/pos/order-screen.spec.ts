import { TestBed } from '@angular/core/testing'
import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { OrderService } from '@vietstar/api-client/operations/orders'
import { PaymentService } from '@vietstar/api-client/operations/payments'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { beforeAll, describe, expect, it } from 'vitest'
import { dialogNamed, part, recorder, refused, renderStaff } from '../../../testing/operations-menu'
import { byText, click, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, type RenderedApp } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'
import { QueryClient } from '../../core/query/query-client'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const CASHIER = [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate, P.paymentsCollect]

const modifier = (modifierId: string, name: string, priceVnd: bigint, soldOut = false) => ({ modifierId, name, priceVnd, soldOut })

/** Cà phê sữa with three groups (Đường exactly 1, Topping up to 2, Đá optional 1); Trà đào and Trà sữa sold out. */
const BRANCH_MENU = {
  menu: {
    branchId: 'b-1',
    categories: [
      {
        categoryId: 'c-1',
        name: 'Đồ uống',
        items: [
          {
            itemId: 'i-1',
            name: 'Cà phê sữa',
            variants: [{ variantId: 'v-1', name: 'M', priceVnd: 29_000n }],
            modifierGroups: [
              {
                groupId: 'g-2',
                name: 'Đường',
                minSelected: 1,
                maxSelected: 1,
                modifiers: [modifier('m-3', 'Ít đường', 0n), modifier('m-4', 'Nhiều đường', 0n, true)],
              },
              {
                groupId: 'g-1',
                name: 'Topping',
                minSelected: 0,
                maxSelected: 2,
                modifiers: [modifier('m-1', 'Trân châu', 5_000n), modifier('m-2', 'Thạch', 6_000n), modifier('m-5', 'Pudding', 7_000n)],
              },
              { groupId: 'g-4', name: 'Đá', minSelected: 0, maxSelected: 1, modifiers: [modifier('m-6', 'Ít đá', 0n)] },
            ],
          },
          {
            itemId: 'i-5',
            name: 'Bạc xỉu',
            variants: [
              { variantId: 'v-8', name: 'M', priceVnd: 32_000n },
              { variantId: 'v-9', name: 'L', priceVnd: 38_000n },
            ],
          },
          { itemId: 'i-3', name: 'Trà đào', soldOut: true, variants: [{ variantId: 'v-5', name: '', priceVnd: 35_000n }] },
          {
            itemId: 'i-4',
            name: 'Trà sữa',
            soldOut: true,
            variants: [
              { variantId: 'v-6', name: 'M', priceVnd: 30_000n },
              { variantId: 'v-7', name: 'L', priceVnd: 36_000n },
            ],
          },
        ],
      },
    ],
  },
}

const ORDER = {
  order: {
    id: 'o-1',
    branchId: 'b-1',
    ticket: 7,
    version: 2n,
    totalVnd: 34_000n,
    lines: [
      {
        id: 'l-1',
        lineNo: 1,
        variantId: 'v-1',
        itemName: 'Cà phê sữa',
        variantName: 'M',
        quantity: 1,
        unitPriceVnd: 34_000n,
        amountVnd: 34_000n,
        modifiers: [
          { modifierId: 'm-3', name: 'Ít đường', priceVnd: 0n },
          { modifierId: 'm-1', name: 'Trân châu', priceVnd: 5_000n },
        ],
      },
    ],
  },
}

/** The radio button or check box of the option labelled `name`. */
function box(dialog: HTMLElement, name: RegExp): HTMLInputElement {
  const input = byText(dialog, 'label', name).querySelector('input')
  if (!input) throw new Error(`no input for ${String(name)}`)
  return input
}

async function counter(
  line: typeof ORDER | (() => typeof ORDER) = ORDER,
  read: typeof ORDER | (() => typeof ORDER) = ORDER,
  url = '/pos/Q1',
  collect: () => object = refused(Code.Unimplemented),
) {
  const { sent, answer } = recorder()
  const app = await renderStaff(url, { global: CASHIER }, (router) => {
    router.service(ShiftService, {
      getCurrentShift: () => ({ shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], version: 1n } }),
    })
    router.service(MenuService, { getBranchMenu: () => BRANCH_MENU })
    router.service(OrderService, {
      createOrder: answer('order', { order: { id: 'o-1', branchId: 'b-1', ticket: 7, version: 1n } }),
      addOrderLine: answer('line', line),
      getOrder: answer('read', read),
    })
    router.service(PaymentService, { collectCashPayment: answer('cash', collect) })
  })
  await findBy(app, () => byText(app.root, 'button', /^Cà phê sữa · M/))
  return { app, sent }
}

async function openCoffee(app: RenderedApp): Promise<HTMLElement> {
  await click(app, byText(app.root, 'button', /^Cà phê sữa · M/))
  return dialogNamed(app, 'Cà phê sữa')
}

describe('the order screen with modifiers and sold-out items', () => {
  it('shows sold-out items disabled and tagged', async () => {
    const { app } = await counter()
    const peach = byText(app.root, 'button', /^Trà đào/) as HTMLButtonElement
    expect(peach.disabled).toBe(true)
    expect(hasText(peach, 'Hết hàng')).toBe(true)
    expect((byText(app.root, 'button', 'Trà sữa cỡ L, 36.000 đồng') as HTMLButtonElement).disabled).toBe(true)
    peach.disabled = false
    await click(app, peach)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('opens the sheet from the name of an item in several sizes, with no size chosen for the cashier', async () => {
    const { app } = await counter()
    await click(app, byText(app.root, 'button', 'Bạc xỉu, chọn cỡ'))
    const dialog = await findBy(app, () => dialogNamed(app, 'Bạc xỉu'))
    expect(dialog.querySelector('[aria-pressed="true"]')).toBeNull()
    expect((byText(dialog, 'button', 'Chọn cỡ để thêm') as HTMLButtonElement).disabled).toBe(true)
    await click(app, byText(dialog, 'button', 'Hủy'))
    // A size tapped on the tile is the one chosen.
    // The name spoken holds the words shown, in the same order.
    expect(byText(app.root, 'button', 'Bạc xỉu cỡ L, 38.000 đồng').textContent.trim()).toBe('L 38.000')
    await click(app, byText(app.root, 'button', 'Bạc xỉu cỡ L, 38.000 đồng'))
    const again = await findBy(app, () => dialogNamed(app, 'Bạc xỉu'))
    expect(byText(again, 'button', /^L/).getAttribute('aria-pressed')).toBe('true')
  })

  it('does not open the sheet from the name of a sold-out item', async () => {
    const { app } = await counter()
    expect((byText(app.root, 'button', 'Trà sữa, chọn cỡ') as HTMLButtonElement).disabled).toBe(true)
  })

  it('shows as tags only what changes: the order is for takeaway in plain words', async () => {
    const { app } = await counter(ORDER, ORDER, '/pos/Q1?order=o-1')
    const panel = await findBy(app, () => {
      expect(hasText(part(app.root, 'vs-order-panel'), 'Vé 7')).toBe(true)
      return part(app.root, 'vs-order-panel')
    })
    expect(hasText(panel, 'Mang đi')).toBe(true)
    expect([...panel.querySelectorAll('vs-pos-tag')].map((tag) => tag.textContent.trim())).toEqual(['Chưa thanh toán', 'Mới tạo'])
  })

  it('keeps the line unsent until each group is within its limits, with a preview of the unit price', async () => {
    const { app } = await counter()
    const dialog = await openCoffee(app)
    const submit = byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê sữa · M') as HTMLButtonElement
    expect(submit.disabled).toBe(true)
    expect(hasText(dialog, 'Chọn Đường: ít nhất 1.')).toBe(true)
    expect(hasText(dialog, 'Bắt buộc, chọn 1')).toBe(true)
    expect(hasText(dialog, 'Không bắt buộc, tối đa 2')).toBe(true)
    expect(hasText(dialog, 'Không bắt buộc, chọn 1')).toBe(true)
    expect(box(dialog, /^Nhiều đường/).disabled).toBe(true)
    expect(hasText(dialog, 'Đơn giá cỡ M:29.000')).toBe(true)

    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Trân châu/))
    await click(app, box(dialog, /^Thạch/))
    expect(box(dialog, /^Pudding/).disabled).toBe(true)
    expect(hasText(dialog, 'Đơn giá cỡ M:40.000')).toBe(true)
    await click(app, box(dialog, /^Thạch/))
    expect(box(dialog, /^Pudding/).disabled).toBe(false)
    await click(app, box(dialog, /^Ít đá/))
    await click(app, box(dialog, /^Không chọn/))
    expect(box(dialog, /^Ít đá/).checked).toBe(false)
    expect(hasText(dialog, 'Đơn giá cỡ M:34.000')).toBe(true)
    expect(submit.disabled).toBe(false)
    expect(hasText(dialog, 'Chọn Đường: ít nhất 1.')).toBe(false)
  })

  it('sends the chosen modifiers with the line and shows them on the order', async () => {
    const { app, sent } = await counter()
    const dialog = await openCoffee(app)
    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Trân châu/))
    await click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê sữa · M'))
    await findBy(app, () => {
      expect(sent['line']).toEqual([
        expect.objectContaining({ orderId: 'o-1', variantId: 'v-1', quantity: 1, modifierIds: ['m-1', 'm-3'] }),
      ])
    })
    const expand = app.root.querySelector<HTMLElement>('button[aria-controls="order-lines"]')
    if (expand) await click(app, expand)
    await findBy(app, () => {
      expect(hasText(app.root, 'Ít đường, Trân châu')).toBe(true)
    })
  })

  it('sends a choice in one order whatever the taps, so a retry after a lost answer keeps its key', async () => {
    let lost = true
    const { app, sent } = await counter(() => {
      if (lost) {
        lost = false
        refused(Code.Unavailable)()
      }
      return ORDER
    })
    const dialog = await openCoffee(app)
    const submit = () => click(app, byText(dialog.parentElement ?? dialog, 'button', 'Thêm 1 × Cà phê sữa · M'))
    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Thạch/))
    await click(app, box(dialog, /^Trân châu/))
    await submit()
    await findBy(app, () => {
      expect(sent['line']).toHaveLength(1)
    })
    // The cashier taps the same toppings again, the other way round, and adds once more.
    await click(app, box(dialog, /^Thạch/))
    await click(app, box(dialog, /^Trân châu/))
    await click(app, box(dialog, /^Trân châu/))
    await click(app, box(dialog, /^Thạch/))
    await submit()
    await findBy(app, () => {
      expect(sent['line']).toHaveLength(2)
    })
    const [first, retry] = sent['line'] as { idempotencyKey: string; modifierIds: string[] }[]
    expect(first?.modifierIds).toEqual(['m-1', 'm-2', 'm-3'])
    expect(retry?.modifierIds).toEqual(['m-1', 'm-2', 'm-3'])
    expect(retry?.idempotencyKey).toBe(first?.idempotencyKey)
  })
})

describe('the add-item sheet', () => {
  const press = (element: HTMLElement, init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
    element.dispatchEvent(event)
    return event
  }
  const actions = (dialog: HTMLElement) => dialog.parentElement ?? dialog

  it('starts focus on the chosen size and ignores a held Enter and the second tap of a double tap', async () => {
    const { app, sent } = await counter()
    const dialog = await openCoffee(app)
    await findBy(app, () => {
      expect(document.activeElement?.getAttribute('aria-pressed')).toBe('true')
      expect(dialog.contains(document.activeElement)).toBe(true)
    })
    await click(app, document.activeElement as HTMLElement)
    expect(sent['line']).toBeUndefined()

    await click(app, box(dialog, /^Ít đường/))
    const submit = byText(actions(dialog), 'button', 'Thêm 1 × Cà phê sữa · M')
    expect(press(submit, { key: 'Enter', repeat: true }).defaultPrevented).toBe(true)
    expect(press(submit, { key: 'Enter' }).defaultPrevented).toBe(false)
    submit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
    await app.stable()
    expect(sent['line']).toBeUndefined()
  })

  it('adds one line when the add button is pressed twice in a row', async () => {
    const { app, sent } = await counter()
    const dialog = await openCoffee(app)
    await click(app, box(dialog, /^Ít đường/))
    const submit = byText(actions(dialog), 'button', 'Thêm 1 × Cà phê sữa · M')
    submit.click()
    submit.click()
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
    })
    submit.click()
    await app.stable()
    expect(sent['line']).toHaveLength(1)
  })

  it('multiplies the reference price by the quantity, within 1 and 99, with the warning beside the add button', async () => {
    const { app } = await counter()
    const dialog = await openCoffee(app)
    const less = byText(dialog, 'button', 'Bớt một') as HTMLButtonElement
    const more = byText(dialog, 'button', 'Thêm một') as HTMLButtonElement
    expect(less.disabled).toBe(true)
    await click(app, box(dialog, /^Trân châu/))
    await click(app, more)
    expect(hasText(dialog, 'Tạm tính (2 × 34.000):68.000')).toBe(true)
    for (let i = 2; i < 99; i++) more.click()
    await app.stable()
    expect(more.disabled).toBe(true)
    expect(hasText(dialog, 'Tạm tính (99 × 34.000):3.366.000')).toBe(true)

    const submit = byText(actions(dialog), 'button', 'Thêm 99 × Cà phê sữa · M')
    expect(submit.getAttribute('aria-describedby')).toContain('add-item-warning')
    const warning = dialog.querySelector('#add-item-warning')
    expect(warning?.textContent).toContain('chưa sửa hay xóa được')
    expect(warning?.parentElement).toBe(submit.parentElement)
  })

  it('creates nothing when it is closed with Escape, and gives focus back to the tile', async () => {
    const { app, sent } = await counter()
    const tile = byText(app.root, 'button', /^Cà phê sữa · M/)
    tile.focus()
    const dialog = await openCoffee(app)
    await findBy(app, () => {
      expect(dialog.contains(document.activeElement)).toBe(true)
    })
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await findBy(app, () => {
      expect(document.querySelector('[role="dialog"]')).toBeNull()
      expect(document.activeElement).toBe(tile)
    })
    expect(sent).toEqual({})
    // An Enter still held on the tile does not open the sheet again.
    expect(press(tile, { key: 'Enter', repeat: true }).defaultPrevented).toBe(true)
  })

  it('shows no total and takes no payment for an order it could not read again', async () => {
    const answers = { fail: false }
    const read = () => (answers.fail ? refused(Code.Internal)() : ORDER)
    const { app, sent } = await counter(ORDER, read, '/pos/Q1?order=o-1')
    const total = () => app.root.querySelector('[data-testid="order-total"]')?.textContent.trim()
    const pay = () => byText(app.root, 'button', /^Thu tiền/) as HTMLButtonElement
    await findBy(app, () => {
      expect([total(), pay().disabled]).toEqual(['34.000', false])
    })
    answers.fail = true
    TestBed.inject(QueryClient).invalidate(OrderService)
    const notice = await findBy(app, () => byText(app.root, 'vs-outdated-notice', /Chưa đọc lại được đơn này/))
    expect([total(), pay().disabled]).toEqual(['—', true])
    answers.fail = false
    const again = byText(notice, 'button', 'Thử lại')
    again.focus()
    await click(app, again)
    await findBy(app, () => {
      expect([total(), pay().disabled]).toEqual(['34.000', false])
    })
    expect(document.activeElement?.closest('vs-order-panel'), 'the focus of the notice stays in the panel').not.toBeNull()
    expect([sent['read']?.length, sent['order'], sent['line']]).toEqual([3, undefined, undefined])
  })

  it('takes no payment in a cash dialog opened before the order could no longer be read', async () => {
    const answers = { fail: false }
    const { app } = await counter(ORDER, () => (answers.fail ? refused(Code.Internal)() : ORDER), '/pos/Q1?order=o-1')
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Thu tiền/)))
    const dialog = await findBy(app, () => dialogNamed(app, 'Thu tiền mặt'))
    const due = () => dialog.querySelector('[data-testid="amount-due"]')?.textContent.trim()
    const confirm = () => byText(dialog, 'button', 'Xác nhận đã thu') as HTMLButtonElement
    await click(app, byText(dialog, 'button', 'Đủ tiền'))
    await findBy(app, () => {
      expect([due(), confirm().disabled]).toEqual(['34.000', false])
    })
    answers.fail = true
    TestBed.inject(QueryClient).invalidate(OrderService)
    const notice = await findBy(app, () => byText(dialog, 'vs-outdated-notice', /Chưa đọc lại được đơn này/))
    expect([due(), confirm().disabled]).toEqual(['—', true])
    answers.fail = false
    const again = byText(notice, 'button', 'Thử lại')
    again.focus()
    await click(app, again)
    await findBy(app, () => {
      expect([due(), confirm().disabled]).toEqual(['34.000', false])
    })
    expect(document.activeElement?.id).toBe('cash-received')
  })

  it.each([Code.Internal, Code.FailedPrecondition, Code.Unavailable])(
    'says that a cash payment failed (code %i) beside the button pressed, outside what scrolls, and keeps the amount',
    async (code) => {
      const { app, sent } = await counter(ORDER, ORDER, '/pos/Q1?order=o-1', refused(code))
      await click(app, await findBy(app, () => byText(app.root, 'button', /^Thu tiền/)))
      const dialog = await findBy(app, () => dialogNamed(app, 'Thu tiền mặt'))
      const confirm = byText(dialog, 'button', 'Xác nhận đã thu')
      expect(dialog.querySelector('[role="alert"]')).toBeNull()
      await click(app, byText(dialog, 'button', '50.000'))
      await click(app, confirm)
      const alert = await findBy(app, () => part(dialog, '[role="alert"]'))
      expect(sent['cash']).toHaveLength(1)
      const actions = confirm.parentElement
      expect([actions?.contains(alert), actions?.contains(part(dialog, '[data-testid="expected-change"]'))]).toEqual([true, true])
      expect(part(dialog, '[data-testid="expected-change"]').textContent.trim()).toBe('16.000')
      expect((part(dialog, '#cash-received') as HTMLInputElement).value).toBe('50.000')
    },
  )

  it('resends only the payment without an answer, with its key, for an order it could not read again', async () => {
    const answers = { fail: false }
    const { app, sent } = await counter(
      ORDER,
      () => (answers.fail ? refused(Code.Internal)() : ORDER),
      '/pos/Q1?order=o-1',
      () =>
        answers.fail
          ? { payment: { id: 'pay-1', orderId: 'o-1', amountVnd: 34_000n, receivedVnd: 34_000n, changeVnd: 0n } }
          : refused(Code.Unavailable)(),
    )
    await click(app, await findBy(app, () => byText(app.root, 'button', /^Thu tiền/)))
    const dialog = await findBy(app, () => dialogNamed(app, 'Thu tiền mặt'))
    const confirm = () => byText(dialog, 'button', 'Xác nhận đã thu') as HTMLButtonElement
    await click(app, byText(dialog, 'button', 'Đủ tiền'))
    await click(app, confirm())
    await findBy(app, () => {
      expect([sent['cash']?.length, confirm().disabled]).toEqual([1, false])
    })
    answers.fail = true
    TestBed.inject(QueryClient).invalidate(OrderService)
    await findBy(app, () => byText(dialog, 'vs-outdated-notice', /Chỉ xác nhận lại được lần thu 34\.000/))
    expect(dialog.querySelector('[data-testid="amount-due"]')?.textContent.trim()).toBe('—')

    // Another amount would be a second payment: neither the button nor Enter sends it.
    const amount = dialog.querySelector<HTMLInputElement>('#cash-received')
    const type = (value: string) => {
      if (!amount) throw new Error('no amount field')
      amount.value = value
      amount.dispatchEvent(new Event('input', { bubbles: true }))
    }
    type('50000')
    await findBy(app, () => {
      expect(confirm().disabled).toBe(true)
    })
    dialog.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    type('34000')
    await findBy(app, () => {
      expect(confirm().disabled).toBe(false)
    })
    await click(app, confirm())
    await findBy(app, () => dialogNamed(app, 'Đã thu tiền'))
    const [first, again, ...others] = sent['cash'] as { idempotencyKey: string; receivedVnd: bigint }[]
    expect([again?.idempotencyKey, again?.receivedVnd, others]).toEqual([first?.idempotencyKey, 34_000n, []])
  })
})

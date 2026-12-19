import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { OrderService } from '@vietstar/api-client/operations/orders'
import { ShiftService } from '@vietstar/api-client/operations/shifts'
import { beforeAll, describe, expect, it } from 'vitest'
import { dialogNamed, recorder, refused, renderStaff } from '../../../testing/operations-menu'
import { byText, click, findBy, hasText, PRELOAD_TIMEOUT_MS, preloadApp, type RenderedApp } from '../../../testing/render-app'
import { P } from '../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const CASHIER = [P.branchesRead, P.menuRead, P.shiftsRead, P.ordersRead, P.ordersCreate]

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

async function counter(line: typeof ORDER | (() => typeof ORDER) = ORDER) {
  const { sent, answer } = recorder()
  const app = await renderStaff('/pos/Q1', { global: CASHIER }, (router) => {
    router.service(ShiftService, {
      getCurrentShift: () => ({ shift: { id: 's-1', branchId: 'b-1', participantIds: ['u-1'], version: 1n } }),
    })
    router.service(MenuService, { getBranchMenu: () => BRANCH_MENU })
    router.service(OrderService, {
      createOrder: answer('order', { order: { id: 'o-1', branchId: 'b-1', ticket: 7, version: 1n } }),
      addOrderLine: answer('line', line),
      getOrder: () => ORDER,
    })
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
    expect(hasText(dialog, 'Đơn giá tạm tính: 29.000')).toBe(true)

    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Ít đường/))
    await click(app, box(dialog, /^Trân châu/))
    await click(app, box(dialog, /^Thạch/))
    expect(box(dialog, /^Pudding/).disabled).toBe(true)
    expect(hasText(dialog, 'Đơn giá tạm tính: 40.000')).toBe(true)
    await click(app, box(dialog, /^Thạch/))
    expect(box(dialog, /^Pudding/).disabled).toBe(false)
    await click(app, box(dialog, /^Ít đá/))
    await click(app, box(dialog, /^Không chọn/))
    expect(box(dialog, /^Ít đá/).checked).toBe(false)
    expect(hasText(dialog, 'Đơn giá tạm tính: 34.000')).toBe(true)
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

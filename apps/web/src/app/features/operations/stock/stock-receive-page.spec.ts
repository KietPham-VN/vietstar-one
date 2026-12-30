import { Code, ConnectError } from '@connectrpc/connect'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService, type ReceiveStockRequest } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { choose } from '../../../../testing/operations-menu'
import {
  byText,
  click,
  currentUser,
  fieldByLabel,
  findBy,
  gate,
  hasText,
  HELD_WAIT,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  renderApp,
  type RenderedApp,
  type,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  localStorage.clear()
})

const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const SUGAR = { id: 'g-1', name: 'Đường', baseUnit: BaseUnit.GRAM, active: true, packUnits: [] }
const LIDS = { id: 'g-2', name: 'Nắp ly', baseUnit: BaseUnit.PIECE, active: true, packUnits: [] }
const RECEIVER = [P.branchesRead, P.ingredientsRead, P.stockReceive, P.stockRead]

const LEAVE = 'Ghi nhận nhập kho'
const STAY = 'Ghi nhận và nhập tiếp'

/** The form at Q1; `answer` is the server's to the `call`-th receipt (from 0). */
async function receiving(answer: (call: number) => Promise<void> | void = () => undefined) {
  const received: ReceiveStockRequest[] = []
  const app = await renderApp('/operations/stock/receive?branch=Q1', (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(RECEIVER) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [SUGAR, LIDS] }),
      listStockBalances: () => ({ balances: [] }),
      receiveStock: async (request) => {
        received.push(request)
        await answer(received.length - 1)
        return { movement: { id: `mv-${String(received.length)}` } }
      },
    })
  })
  await findBy(app, () => fieldByLabel(app.root, 'Nguyên liệu'))
  return { app, received }
}

const value = (app: RenderedApp, label: string | RegExp) => (fieldByLabel(app.root, label) as HTMLInputElement | HTMLSelectElement).value
const press = (app: RenderedApp, name: string) => click(app, byText(app.root, 'button', name))

/** Fills in what differs from line to line of a delivery. */
async function line(app: RenderedApp, ingredient: string, quantity: string, cost: string): Promise<void> {
  await choose(app, fieldByLabel(app.root, 'Nguyên liệu'), ingredient)
  const unit = fieldByLabel(app.root, 'Đơn vị') as HTMLSelectElement
  await choose(app, unit, unit.options[1]?.value ?? '')
  await type(app, fieldByLabel(app.root, 'Số lượng'), quantity)
  await type(app, fieldByLabel(app.root, /^Đơn giá/), cost)
}

const unavailable = () => new ConnectError('down', Code.Unavailable)
const keysOf = (received: ReceiveStockRequest[]) => received.map((request) => request.idempotencyKey)

describe('receiving one ingredient after another', () => {
  it('keeps what the document says, empties the line and returns to the ingredient', async () => {
    const { app, received } = await receiving()
    await type(app, fieldByLabel(app.root, 'Số chứng từ'), 'PN-01')
    await type(app, fieldByLabel(app.root, 'Ghi chú'), 'Giao buổi sáng')
    const at = value(app, 'Thời điểm nhận hàng')
    await line(app, 'g-1', '2', '20')
    await press(app, STAY)
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ghi nhận nhập kho: Đường, 2 g.')).toBe(true)
    })
    const shared = ['Chi nhánh', 'Thời điểm nhận hàng', 'Số chứng từ', 'Ghi chú'].map((label) => value(app, label))
    expect(shared).toEqual(['b-1', at, 'PN-01', 'Giao buổi sáng'])
    expect(['Nguyên liệu', 'Đơn vị', 'Số lượng', /^Đơn giá/].map((label) => value(app, label))).toEqual(['', '', '', ''])
    expect(document.activeElement).toBe(fieldByLabel(app.root, 'Nguyên liệu'))
    // The empty line is a new one, not a wrong one.
    expect(app.root.querySelector('[role="alert"]')).toBeNull()

    // The last line leaves for the stock, as before.
    await line(app, 'g-2', '5', '300')
    await press(app, LEAVE)
    await findBy(app, () => {
      expect(hasText(app.root, 'Tồn kho hiện tại')).toBe(true)
    })
    expect(received).toMatchObject([
      { branchId: 'b-1', ingredientId: 'g-1', quantity: { milli: 2_000n }, reference: 'PN-01', note: 'Giao buổi sáng' },
      { branchId: 'b-1', ingredientId: 'g-2', quantity: { milli: 5_000n }, reference: 'PN-01', note: 'Giao buổi sáng' },
    ])
    expect(received[1]?.receivedAt).toEqual(received[0]?.receivedAt)
  })

  it('records a second line like the first as a receipt of its own', async () => {
    const { app, received } = await receiving()
    for (const calls of [1, 2]) {
      await line(app, 'g-1', '2', '20')
      await press(app, STAY)
      await findBy(app, () => {
        expect(received).toHaveLength(calls)
        expect(value(app, 'Nguyên liệu')).toBe('')
      })
    }
    expect(new Set(keysOf(received)).size).toBe(2)
  })

  it('sends a receipt without an answer again under its own key, also after another line and with the other button', async () => {
    const { app, received } = await receiving((call) => {
      if (call === 0) throw unavailable()
    })
    await line(app, 'g-1', '2', '20')
    await press(app, STAY)
    await findBy(app, () => {
      expect(hasText(app.root, 'Gửi lại đúng nội dung này sẽ không bị ghi trùng.')).toBe(true)
    })
    // Nothing is emptied: the line is still to be recorded.
    expect(value(app, 'Số lượng')).toBe('2')
    // Another line goes first.
    await line(app, 'g-2', '5', '300')
    await press(app, STAY)
    await findBy(app, () => {
      expect(value(app, 'Nguyên liệu')).toBe('')
    })
    await line(app, 'g-1', '2', '20')
    await press(app, LEAVE)
    await findBy(app, () => {
      expect(received).toHaveLength(3)
    })
    const [first, other, again] = keysOf(received)
    expect(again).toBe(first)
    expect(other).not.toBe(first)
  })

  it('sends one receipt while the answer is on its way, whichever button is pressed', async () => {
    const held = gate()
    const { app, received } = await receiving(() => held.promise)
    await line(app, 'g-1', '2', '20')
    byText(app.root, 'button', STAY).click()
    await vi.waitFor(() => {
      expect(received).toHaveLength(1)
      expect(byText(app.root, 'button', STAY).classList).toContain('ant-btn-loading')
      expect((byText(app.root, 'button', LEAVE) as HTMLButtonElement).disabled).toBe(true)
    }, HELD_WAIT)
    byText(app.root, 'button', STAY).click()
    byText(app.root, 'button', LEAVE).click()
    app.root.querySelector('form')?.dispatchEvent(new Event('submit', { cancelable: true }))
    held.open()
    await findBy(app, () => {
      expect(value(app, 'Nguyên liệu')).toBe('')
    })
    expect(received).toHaveLength(1)
  })

  it('checks the line before it is sent', async () => {
    const { app, received } = await receiving()
    await press(app, STAY)
    expect(hasText(app.root, 'Chọn nguyên liệu.')).toBe(true)
    expect(received).toEqual([])
  })
})

import { type Timestamp, timestampDate } from '@bufbuild/protobuf/wkt'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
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
  type RenderedApp,
  tableByCaption,
  type,
  typeDay,
} from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)
beforeEach(() => {
  localStorage.clear()
})

const Q1 = { id: 'b-1', code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi', timeZone: 'Asia/Ho_Chi_Minh', active: true, version: 1n }
const SUGAR = {
  id: 'g-1',
  name: 'Đường',
  baseUnit: BaseUnit.GRAM,
  active: true,
  packUnits: [
    { id: 'p-1', name: 'Bao', factor: { milli: 50_000_000n }, active: true },
    { id: 'p-2', name: 'Muỗng', factor: { milli: 1_500n }, active: true },
  ],
}
const LIDS = { id: 'g-2', name: 'Nắp ly', baseUnit: BaseUnit.PIECE, active: true, packUnits: [] }

const RECEIVER = [P.branchesRead, P.ingredientsRead, P.stockReceive]

/** The hint or error the field labelled `label` is described by. */
function described(app: RenderedApp, label: string | RegExp): string {
  const id = fieldByLabel(app.root, label).getAttribute('aria-describedby')
  return (id && document.getElementById(id)?.textContent.trim()) ?? ''
}

function stock(path: string, codes: string[], received: object[] = []) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [SUGAR, LIDS] }),
      listStockBalances: () => ({
        balances: [{ ingredientId: 'g-1', ingredientName: 'Đường', baseUnit: BaseUnit.GRAM, quantity: { milli: 150_000_000n } }],
      }),
      listStockMovements: () => ({
        movements: [
          {
            id: 'mv-1',
            ingredientId: 'g-1',
            type: StockMovementType.RECEIPT,
            quantity: { milli: 150_000_000n },
            balanceAfter: { milli: 150_000_000n },
            enteredQuantity: { milli: 3_000n },
            packUnitId: 'p-1',
            packFactor: { milli: 50_000_000n },
            unitCost: { microVnd: 20_000_000n },
          },
        ],
      }),
      receiveStock: (request) => {
        received.push(request)
        return { movement: { id: 'mv-2' } }
      },
    })
  })
}

async function typeTime(app: RenderedApp, time: string): Promise<void> {
  const field = fieldByLabel(app.root, 'Giờ nhận hàng')
  field.focus()
  await type(app, field, time)
  field.blur()
  await app.stable()
}

async function pick(app: RenderedApp, label: string, value: string): Promise<void> {
  const select = await findBy(app, () => fieldByLabel(app.root, label) as HTMLSelectElement)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

describe('the unit of a receipt', () => {
  it('waits for the ingredient, then for a choice, and the price waits for the unit', async () => {
    const received: object[] = []
    const app = await stock('/operations/stock/receive?branch=Q1', RECEIVER, received)
    const unit = (await findBy(app, () => fieldByLabel(app.root, 'Đơn vị'))) as HTMLSelectElement
    const cost = () => fieldByLabel(app.root, /^Đơn giá/) as HTMLInputElement
    await findBy(app, () => {
      expect([unit.disabled, cost().disabled]).toEqual([true, true])
    })
    expect(described(app, 'Đơn vị')).toBe('Chọn nguyên liệu trước.')
    await click(app, byText(app.root, 'button', 'Ghi nhận nhập kho'))
    expect(described(app, 'Nguyên liệu')).toBe('Chọn nguyên liệu.')
    await pick(app, 'Nguyên liệu', 'g-1')
    expect([unit.disabled, unit.value, cost().disabled]).toEqual([false, '', true])
    expect(described(app, 'Đơn vị')).toBe('Chọn đơn vị.')
    await pick(app, 'Đơn vị', 'pack-p-1')
    expect(cost().disabled).toBe(false)
    expect(described(app, 'Số lượng')).toMatch(/^Nhập số lớn hơn 0/)
    expect(received).toEqual([])
  })

  it('clears the price when the unit changes, and the unit and conversion too when the ingredient changes', async () => {
    const app = await stock('/operations/stock/receive?branch=Q1', RECEIVER)
    const cost = () => fieldByLabel(app.root, /^Đơn giá/) as HTMLInputElement
    await pick(app, 'Nguyên liệu', 'g-1')
    await pick(app, 'Đơn vị', 'pack-p-1')
    expect(described(app, 'Số lượng')).toBe('1 Bao = 50.000 g')
    await type(app, fieldByLabel(app.root, 'Số lượng'), '2')
    await type(app, cost(), '1.000.000')
    // A price per bag is never read as a price per gram.
    await pick(app, 'Đơn vị', 'unit-1')
    expect(cost().value).toBe('')
    expect(described(app, 'Đơn giá (VND / g)')).toBe('Đã xóa đơn giá của đơn vị cũ. Nhập giá cho 1 g.')
    expect(described(app, 'Số lượng')).toBe('')
    await type(app, cost(), '20')
    expect(described(app, 'Đơn giá (VND / g)')).toMatch(/^Giá cho 1 g theo chứng từ nhập/)
    await pick(app, 'Đơn vị', 'unit-2')
    expect(described(app, 'Số lượng')).toBe('2 kg = 2.000 g')
    await type(app, cost(), '20.000')
    await pick(app, 'Nguyên liệu', 'g-2')
    expect((fieldByLabel(app.root, 'Đơn vị') as HTMLSelectElement).value).toBe('')
    expect([cost().value, cost().disabled]).toEqual(['', true])
    expect(described(app, 'Đơn giá (VND / đơn vị)')).toBe('Đã xóa đơn giá cũ. Chọn đơn vị rồi nhập lại.')
    expect(described(app, 'Số lượng')).toBe('')
  })
})

describe('the receiving time', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it('is confirmed in the zone of the branch and sent as the instant typed', async () => {
    process.env['TZ'] = 'Europe/Paris'
    const received: { receivedAt?: Timestamp }[] = []
    const app = await stock('/operations/stock/receive?branch=Q1', RECEIVER, received)
    await pick(app, 'Nguyên liệu', 'g-1')
    await pick(app, 'Đơn vị', 'unit-2')
    await type(app, fieldByLabel(app.root, 'Số lượng'), '1,25')
    await type(app, fieldByLabel(app.root, /^Đơn giá/), '12,5')
    await typeDay(app, fieldByLabel(app.root, 'Thời điểm nhận hàng'), '15/01/2026')
    await typeTime(app, '25:99')
    // Nothing is said about a moment that is not one, and nothing is sent for it.
    expect(described(app, 'Thời điểm nhận hàng')).toBe('')
    await click(app, byText(app.root, 'button', 'Ghi nhận nhập kho'))
    expect(described(app, 'Giờ nhận hàng')).toBe('Nhập ngày và giờ nhận hàng, ví dụ 24/12/2026 và 17:58.')
    expect(received).toEqual([])
    await typeTime(app, '11:58')
    expect(described(app, 'Thời điểm nhận hàng')).toBe('15/01/2026 17:58 · Giờ Việt Nam. Ô nhập dùng giờ của thiết bị này.')
    await click(app, byText(app.root, 'button', 'Ghi nhận nhập kho'))
    await findBy(app, () => {
      expect(received).toMatchObject([{ quantity: { milli: 1_250n }, unit: EnteredUnit.KILOGRAM, unitCost: { microVnd: 12_500_000n } }])
    })
    const sent = received[0]?.receivedAt
    expect(sent && timestampDate(sent).toISOString()).toBe('2026-01-15T10:58:00.000Z')
  })
})

describe('receipts in pack units', () => {
  it('counts packs at a price per pack and previews the base quantity', async () => {
    const received: Record<string, unknown>[] = []
    const app = await stock('/operations/stock/receive?branch=Q1', [P.branchesRead, P.ingredientsRead, P.stockReceive], received)
    await pick(app, 'Nguyên liệu', 'g-1')
    await pick(app, 'Đơn vị', 'pack-p-1')
    expect(hasText(app.root, 'Đơn giá (VND / Bao)')).toBe(true)
    await type(app, fieldByLabel(app.root, 'Số lượng'), '3')
    expect(described(app, 'Số lượng')).toBe('Xem trước: 3 Bao = 150.000 g (1 Bao = 50.000 g)')
    await type(app, fieldByLabel(app.root, /^Đơn giá/), '1.000.000')
    await click(app, byText(app.root, 'button', 'Ghi nhận nhập kho'))
    await findBy(app, () => {
      expect(received).toMatchObject([
        {
          branchId: 'b-1',
          ingredientId: 'g-1',
          quantity: { milli: 3_000n },
          unit: EnteredUnit.GRAM,
          packUnitId: 'p-1',
          unitCost: { microVnd: 1_000_000_000_000n },
        },
      ])
    })
  })

  it('refuses a pack quantity whose base quantity needs more than three decimals', async () => {
    const received: Record<string, unknown>[] = []
    const app = await stock('/operations/stock/receive?branch=Q1', [P.branchesRead, P.ingredientsRead, P.stockReceive], received)
    await pick(app, 'Nguyên liệu', 'g-1')
    await pick(app, 'Đơn vị', 'pack-p-2')
    await type(app, fieldByLabel(app.root, 'Số lượng'), '0,001')
    await type(app, fieldByLabel(app.root, /^Đơn giá/), '1.000')
    await click(app, byText(app.root, 'button', 'Ghi nhận nhập kho'))
    expect(hasText(app.root, 'Số lượng quy về đơn vị cơ bản có quá 3 chữ số thập phân.')).toBe(true)
    expect(received).toEqual([])
  })

  it('shows a pack receipt in the history as packs times the factor kept', async () => {
    const app = await stock('/operations/stock?branch=Q1', [P.branchesRead, P.stockRead, P.ingredientsRead])
    await findBy(app, () => {
      expect(hasText(tableByCaption(app.root, 'Lịch sử kho'), '3 Bao × 50.000 g · 20 ₫/g')).toBe(true)
    })
  })
})

import { AuthService } from '@vietstar/api-client/identity/auth'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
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
  type RenderedApp,
  tableByCaption,
  type,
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

function stock(path: string, codes: string[], received: object[] = []) {
  return renderApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
    router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients: [SUGAR] }),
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

async function pick(app: RenderedApp, label: string, value: string): Promise<void> {
  const select = await findBy(app, () => fieldByLabel(app.root, label) as HTMLSelectElement)
  select.value = value
  select.dispatchEvent(new Event('change', { bubbles: true }))
  await app.stable()
}

describe('receipts in pack units', () => {
  it('counts packs at a price per pack and previews the base quantity', async () => {
    const received: Record<string, unknown>[] = []
    const app = await stock('/operations/stock/receive?branch=Q1', [P.branchesRead, P.ingredientsRead, P.stockReceive], received)
    await pick(app, 'Nguyên liệu', 'g-1')
    await pick(app, 'Đơn vị', 'pack-p-1')
    expect(hasText(app.root, 'Đơn giá (VND / Bao)')).toBe(true)
    await type(app, fieldByLabel(app.root, 'Số lượng'), '3')
    expect(hasText(app.root, 'Xem trước: 3 Bao × 50.000 g = 150.000 g')).toBe(true)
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

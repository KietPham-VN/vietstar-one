import { Code, ConnectError } from '@connectrpc/connect'
import { BranchService } from '@vietstar/api-client/operations/branches'
import {
  IngredientKind,
  InventoryService,
  type RecordCoffeeBatchRequest,
  StockMovementType,
} from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { beforeAll, describe, expect, it } from 'vitest'
import { choose, Q1, renderStaff } from '../../../../testing/operations-menu'
import { byText, click, fieldByLabel, findBy, hasText, preloadApp, PRELOAD_TIMEOUT_MS, type } from '../../../../testing/render-app'
import { P } from '../../../core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

const Q2 = { ...Q1, id: 'b-2', code: 'Q2' }
const GROUNDS = { id: 'grounds', name: 'Cà phê bột A', active: true, kind: IngredientKind.RAW, baseUnit: BaseUnit.GRAM }
const BREWED = { id: 'brewed', name: 'Cà phê pha A', active: true, kind: IngredientKind.SEMI_FINISHED, baseUnit: BaseUnit.MILLILITRE }
const INGREDIENTS = [GROUNDS, BREWED, { ...BREWED, id: 'milk', kind: IngredientKind.RAW }, { ...GROUNDS, id: 'inactive', active: false }]
const GRANTS = { global: [P.branchesRead, P.ingredientsRead, P.stockRead, P.stockReceive, P.ordersRead] }

async function openBatch(ingredients = INGREDIENTS, answer: (attempt: number) => void = () => undefined) {
  const sent: RecordCoffeeBatchRequest[] = []
  const app = await renderStaff('/operations/stock/coffee-batch?branch=Q1', GRANTS, (router) => {
    router.service(BranchService, { listBranches: () => ({ branches: [Q1, Q2] }) })
    router.service(InventoryService, {
      listIngredients: () => ({ ingredients }),
      recordCoffeeBatch: (request) => {
        sent.push(request)
        answer(sent.length)
        return { batchId: 'batch-1' }
      },
    })
  })
  return { app, sent }
}

describe('recording a coffee batch', () => {
  it('posts the actual quantities and uses the same key when an answer is lost', async () => {
    const { app, sent } = await openBatch(INGREDIENTS, (attempt) => {
      if (attempt === 1) throw new ConnectError('lost answer', Code.Unavailable)
    })
    const grounds = (await findBy(app, () => fieldByLabel(app.root, 'Cà phê bột'))) as HTMLSelectElement
    const brewed = fieldByLabel(app.root, 'Cà phê pha') as HTMLSelectElement
    expect([...grounds.options].map((option) => option.value)).toEqual(['', GROUNDS.id])
    expect([...brewed.options].map((option) => option.value)).toEqual(['', BREWED.id])

    await choose(app, fieldByLabel(app.root, 'Chi nhánh'), Q2.code)
    await findBy(app, () => {
      expect((fieldByLabel(app.root, 'Chi nhánh') as HTMLSelectElement).value).toBe(Q2.code)
    })
    await choose(app, fieldByLabel(app.root, 'Cà phê bột'), GROUNDS.id)
    await choose(app, fieldByLabel(app.root, 'Cà phê pha'), BREWED.id)
    const amount = fieldByLabel(app.root, 'Lượng bột đã dùng (g)') as HTMLInputElement
    const yieldField = fieldByLabel(app.root, 'Lượng cà phê thu được (ml)') as HTMLInputElement
    const save = () => byText(app.root, 'button', 'Ghi mẻ pha') as HTMLButtonElement
    await type(app, amount, '-40')
    expect(amount.getAttribute('aria-invalid')).toBe('true')
    expect(save().disabled).toBe(true)
    await type(app, amount, '40,5')
    await type(app, yieldField, '90')
    await click(app, save())
    await findBy(app, () => {
      expect(app.root.querySelector('vs-error-alert')).not.toBeNull()
      expect(save().disabled).toBe(false)
    })
    expect(amount.value).toBe('40,5')
    await click(app, save())
    await findBy(app, () => {
      expect(hasText(document.body, 'Đã ghi mẻ pha cà phê.')).toBe(true)
      expect([amount.value, yieldField.value]).toEqual(['', ''])
    })
    expect(sent).toHaveLength(2)
    expect(sent[0]).toMatchObject({
      branchId: Q2.id,
      groundsId: GROUNDS.id,
      grounds: { milli: 40_500n },
      brewedCoffeeId: BREWED.id,
      brewedCoffee: { milli: 90_000n },
    })
    expect(sent[0]?.idempotencyKey).toBeTruthy()
    expect(sent[1]?.idempotencyKey).toBe(sent[0]?.idempotencyKey)
  })

  it('asks for configured ingredients when there is no eligible yield', async () => {
    const { app } = await openBatch([GROUNDS])
    await findBy(app, () => {
      expect(hasText(app.root, 'Chưa đủ nguyên liệu để ghi mẻ')).toBe(true)
      expect(hasText(app.root, 'Lượng cà phê thu được')).toBe(false)
    })
  })

  it('shows the common batch ID on both types of movement without opening an order', async () => {
    const app = await renderStaff('/operations/stock?branch=Q1&ingredient=grounds', GRANTS, (router) => {
      router.service(BranchService, { listBranches: () => ({ branches: [Q1] }) })
      router.service(InventoryService, {
        listIngredients: () => ({ ingredients: INGREDIENTS }),
        listStockBalances: () => ({
          balances: [GROUNDS, BREWED].map((ingredient) => ({
            ingredientId: ingredient.id,
            ingredientName: ingredient.name,
            baseUnit: ingredient.baseUnit,
          })),
        }),
        listStockMovements: ({ ingredientId }) => ({
          movements: [
            {
              id: ingredientId,
              ingredientId,
              type: ingredientId === GROUNDS.id ? StockMovementType.BATCH_CONSUMPTION : StockMovementType.BATCH_PRODUCTION,
              quantity: { milli: ingredientId === GROUNDS.id ? -40_000n : 90_000n },
              sourceType: 'coffee_batch',
              sourceId: 'batch-1',
            },
          ],
        }),
      })
    })
    await findBy(app, () => {
      expect(byText(app.root, 'a', 'Ghi mẻ pha')).toBeTruthy()
      expect(hasText(app.root, 'Xuất bột pha mẻ')).toBe(true)
    })
    expect(hasText(app.root, 'Mẻ batch-1')).toBe(true)
    await choose(app, fieldByLabel(app.root, 'Nguyên liệu'), BREWED.id)
    await findBy(app, () => {
      expect(hasText(app.root, 'Nhập cà phê pha')).toBe(true)
      expect(hasText(app.root, 'Mẻ batch-1')).toBe(true)
      expect(hasText(app.root, 'Xem đơn')).toBe(false)
    })
  })
})

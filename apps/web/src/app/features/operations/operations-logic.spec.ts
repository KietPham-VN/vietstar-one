import { create } from '@bufbuild/protobuf'
import { type Ingredient, IngredientSchema } from '@vietstar/api-client/operations/inventory'
import { RecipeSchema } from '@vietstar/api-client/operations/recipes'
import { DailyFiguresSchema } from '@vietstar/api-client/operations/reports'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { describe, expect, it } from 'vitest'
import { compareCodeUnits } from '../../core/format/text'
import { figureRows } from './figures/figure-table'
import { menuItemErrors } from './menu/menu-item-create-page'
import { periodBounds } from './stock/stock-movements'
import { checkDraft, draftFrom, unitFor } from './recipes/recipe-draft'

describe('menu item form', () => {
  const sizes = (...rows: [string, string][]) => rows.map(([name, price], key) => ({ key, name, price }))

  it('accepts a category, a name and priced sizes', () => {
    expect(menuItemErrors({ category: 'c', name: 'Cà phê sữa đá', single: false, sizes: sizes(['M', '29.000'], ['L', '35000']) })).toEqual(
      {},
    )
    expect(menuItemErrors({ category: 'c', name: 'Bạc xỉu', single: true, sizes: sizes(['', '0']) })).toEqual({})
  })

  it('names what is missing, duplicated or out of range', () => {
    const errors = menuItemErrors({ category: '', name: ' ', single: false, sizes: sizes(['M', '29.000'], ['m', '100.000.001']) })
    expect(Object.keys(errors).toSorted(compareCodeUnits)).toEqual(['category', 'name', 'size-name-1', 'size-price-1'])
    expect(errors['size-name-1']).toBe('Tên cỡ bị trùng.')
  })
})

describe('recipe draft', () => {
  const beans = create(IngredientSchema, { id: 'b', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM })
  const milk = create(IngredientSchema, { id: 'm', name: 'Sữa đặc', baseUnit: BaseUnit.MILLILITRE })
  const byId = new Map<string, Ingredient>([
    ['b', beans],
    ['m', milk],
  ])

  it('sends exact thousandths in the unit typed', () => {
    const { errors, lines } = checkDraft(
      [
        { key: 1, ingredientId: 'b', quantity: '0,018', unit: EnteredUnit.KILOGRAM },
        { key: 2, ingredientId: 'm', quantity: '30', unit: EnteredUnit.MILLILITRE },
      ],
      byId,
    )
    expect(errors).toEqual({})
    expect(lines).toEqual([
      { ingredientId: 'b', quantity: { milli: 18n }, unit: EnteredUnit.KILOGRAM },
      { ingredientId: 'm', quantity: { milli: 30_000n }, unit: EnteredUnit.MILLILITRE },
    ])
  })

  it('refuses a repeated ingredient, a unit of another dimension and a quantity with a dot', () => {
    const { errors, lines } = checkDraft(
      [
        { key: 1, ingredientId: 'b', quantity: '18', unit: EnteredUnit.GRAM },
        { key: 2, ingredientId: 'b', quantity: '1.5', unit: EnteredUnit.GRAM },
        { key: 3, ingredientId: 'm', quantity: '30', unit: EnteredUnit.KILOGRAM },
      ],
      byId,
    )
    expect(Object.keys(errors).toSorted(compareCodeUnits)).toEqual(['ingredient-1', 'quantity-1', 'quantity-2'])
    expect(lines).toHaveLength(1)
  })

  it('starts the next version from the current one in base units', () => {
    const recipe = create(RecipeSchema, {
      version: 1,
      lines: [{ ingredientId: 'b', quantity: { milli: 1_250_500n }, baseUnit: BaseUnit.GRAM }],
    })
    let key = 0
    expect(draftFrom(recipe, () => key++)).toEqual([{ key: 0, ingredientId: 'b', quantity: '1250,5', unit: EnteredUnit.GRAM }])
    // 1001 kg is 1.001.000 g, beyond what may be entered in grams: it comes back in kilograms and passes the check.
    const large = create(RecipeSchema, {
      version: 2,
      lines: [{ ingredientId: 'b', quantity: { milli: 1_001_000_000n }, baseUnit: BaseUnit.GRAM }],
    })
    const restored = draftFrom(large, () => key++)
    expect(restored).toEqual([{ key: 1, ingredientId: 'b', quantity: '1001', unit: EnteredUnit.KILOGRAM }])
    expect(checkDraft(restored, new Map([['b', beans]])).errors).toEqual({})
    expect(unitFor(milk, EnteredUnit.KILOGRAM)).toBe(EnteredUnit.MILLILITRE)
    expect(unitFor(beans, EnteredUnit.KILOGRAM)).toBe(EnteredUnit.KILOGRAM)
  })
})

describe('stock history period', () => {
  it('sends the chosen days as a half-open period in local time', () => {
    const { from, to } = periodBounds('2026-12-18', '2026-12-19')
    expect(from?.getTime()).toBe(new Date(2026, 11, 18).getTime())
    expect(to?.getTime()).toBe(new Date(2026, 11, 20).getTime())
    expect(periodBounds('', '')).toEqual({ from: undefined, to: undefined })
  })
})

describe('figure rows', () => {
  it('lists the transactions behind a total with the POS order number', () => {
    const figures = create(DailyFiguresSchema, {
      collections: [{ paymentId: 'p', orderNumber: 7n, method: 'cash', amountVnd: 58_000n }],
      servedLines: [{ lineId: 'l', orderNumber: 7n, quantity: 2, itemName: 'Cà phê sữa đá', variantName: 'M', amountVnd: 58_000n }],
    })
    expect(figureRows(figures, 'collections', 'Q1')).toMatchObject([{ order: 'Q1-0007', text: 'Tiền mặt', amount: 58_000n }])
    expect(figureRows(figures, 'served', 'Q1')[0]?.text).toMatch(/^2 × Cà phê sữa đá · M/)
  })
})

import { create } from '@bufbuild/protobuf'
import { type Ingredient, IngredientSchema } from '@vietstar/api-client/operations/inventory'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import { RecipeSchema } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { describe, expect, it } from 'vitest'
import { compareCodeUnits } from '../../../core/format/text'
import { checkDraft, type DraftLine, draftFrom, modesText, unitFor } from './recipe-draft'

const ALL = [ServiceMode.DINE_IN, ServiceMode.TAKEAWAY, ServiceMode.DELIVERY]
const beans = create(IngredientSchema, { id: 'b', name: 'Cà phê hạt', baseUnit: BaseUnit.GRAM })
const milk = create(IngredientSchema, { id: 'm', name: 'Sữa đặc', baseUnit: BaseUnit.MILLILITRE })
const byId = new Map<string, Ingredient>([
  ['b', beans],
  ['m', milk],
])
const line = (key: number, ingredientId: string, quantity: string, unit: EnteredUnit, modes = ALL): DraftLine => ({
  key,
  ingredientId,
  quantity,
  unit,
  modes,
})

describe('recipe draft', () => {
  it('sends exact thousandths in the unit typed, and every mode as an empty list', () => {
    const { errors, lines } = checkDraft([line(1, 'b', '0,018', EnteredUnit.KILOGRAM), line(2, 'm', '30', EnteredUnit.MILLILITRE)], byId)
    expect(errors).toEqual({})
    expect(lines).toEqual([
      { ingredientId: 'b', quantity: { milli: 18n }, unit: EnteredUnit.KILOGRAM, serviceModes: [] },
      { ingredientId: 'm', quantity: { milli: 30_000n }, unit: EnteredUnit.MILLILITRE, serviceModes: [] },
    ])
  })

  it('refuses a repeated ingredient for the same modes, a unit of another dimension and a quantity with a dot', () => {
    const { errors, lines } = checkDraft(
      [line(1, 'b', '18', EnteredUnit.GRAM), line(2, 'b', '1.5', EnteredUnit.GRAM), line(3, 'm', '30', EnteredUnit.KILOGRAM)],
      byId,
    )
    expect(Object.keys(errors).toSorted(compareCodeUnits)).toEqual(['ingredient-1', 'quantity-1', 'quantity-2'])
    expect(errors['ingredient-1']).toBe('Nguyên liệu này đã có ở dòng trên cho cùng hình thức phục vụ.')
    expect(lines).toHaveLength(1)
  })

  it('accepts one ingredient twice for disjoint modes, in contract order', () => {
    const { errors, lines } = checkDraft(
      [
        line(1, 'b', '150', EnteredUnit.GRAM, [ServiceMode.DINE_IN]),
        line(2, 'b', '120', EnteredUnit.GRAM, [ServiceMode.DELIVERY, ServiceMode.TAKEAWAY]),
      ],
      byId,
    )
    expect(errors).toEqual({})
    expect(lines.map((l) => l.serviceModes)).toEqual([[ServiceMode.DINE_IN], [ServiceMode.TAKEAWAY, ServiceMode.DELIVERY]])
  })

  it('refuses overlapping modes and a line without a mode', () => {
    const { errors } = checkDraft(
      [
        line(1, 'b', '150', EnteredUnit.GRAM, [ServiceMode.DINE_IN, ServiceMode.TAKEAWAY]),
        line(2, 'b', '120', EnteredUnit.GRAM, [ServiceMode.TAKEAWAY]),
        line(3, 'm', '30', EnteredUnit.MILLILITRE, []),
      ],
      byId,
    )
    expect(Object.keys(errors).toSorted(compareCodeUnits)).toEqual(['ingredient-1', 'modes-2'])
    expect(errors['modes-2']).toBe('Chọn ít nhất một hình thức phục vụ.')
  })

  it('needs one line and allows fifty', () => {
    expect(checkDraft([], byId).errors['lines']).toBe('Công thức cần ít nhất một nguyên liệu.')
    const many = Array.from({ length: 51 }, (_, key) => line(key, '', '', EnteredUnit.UNSPECIFIED))
    expect(checkDraft(many, byId).errors['lines']).toBe('Công thức có tối đa 50 nguyên liệu.')
  })

  it('starts the next version from the current one in base units, with its modes', () => {
    const recipe = create(RecipeSchema, {
      version: 1,
      lines: [
        { ingredientId: 'b', quantity: { milli: 1_250_500n }, baseUnit: BaseUnit.GRAM },
        { ingredientId: 'm', quantity: { milli: 30_000n }, baseUnit: BaseUnit.MILLILITRE, serviceModes: [ServiceMode.TAKEAWAY] },
      ],
    })
    let key = 0
    expect(draftFrom(recipe, () => key++)).toEqual([
      line(0, 'b', '1250,5', EnteredUnit.GRAM),
      line(1, 'm', '30', EnteredUnit.MILLILITRE, [ServiceMode.TAKEAWAY]),
    ])
    // 1001 kg is 1.001.000 g, beyond what may be entered in grams: it comes back in kilograms and passes the check.
    const large = create(RecipeSchema, {
      version: 2,
      lines: [{ ingredientId: 'b', quantity: { milli: 1_001_000_000n }, baseUnit: BaseUnit.GRAM }],
    })
    const restored = draftFrom(large, () => key++)
    expect(restored).toEqual([line(2, 'b', '1001', EnteredUnit.KILOGRAM)])
    expect(checkDraft(restored, new Map([['b', beans]])).errors).toEqual({})
    expect(draftFrom(null, () => key++)).toEqual([line(3, '', '', EnteredUnit.UNSPECIFIED)])
    expect(unitFor(milk, EnteredUnit.KILOGRAM)).toBe(EnteredUnit.MILLILITRE)
    expect(unitFor(beans, EnteredUnit.KILOGRAM)).toBe(EnteredUnit.KILOGRAM)
    expect(unitFor(undefined, EnteredUnit.KILOGRAM)).toBe(EnteredUnit.UNSPECIFIED)
  })

  it('names the modes of a stored line', () => {
    expect(modesText([])).toBe('Mọi hình thức')
    expect(modesText(ALL)).toBe('Mọi hình thức')
    expect(modesText([ServiceMode.DELIVERY, ServiceMode.TAKEAWAY])).toBe('Mang đi, Giao hàng')
  })
})

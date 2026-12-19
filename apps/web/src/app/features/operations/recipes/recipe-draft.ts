import type { Ingredient } from '@vietstar/api-client/operations/inventory'
import type { Recipe } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { enteredUnitsFor, formatMilli, MAX_RECIPE_MILLI, parseQuantity } from '../../../core/operations/values'
import { QUANTITY_ERROR } from '../shared/validation'

/** One line of a recipe being written: the ingredient, the quantity as typed and the unit it is typed in. */
export interface DraftLine {
  key: number
  ingredientId: string
  quantity: string
  unit: EnteredUnit
}

const BASE_ENTERED: Readonly<Record<BaseUnit, EnteredUnit>> = {
  [BaseUnit.UNSPECIFIED]: EnteredUnit.UNSPECIFIED,
  [BaseUnit.GRAM]: EnteredUnit.GRAM,
  [BaseUnit.MILLILITRE]: EnteredUnit.MILLILITRE,
  [BaseUnit.PIECE]: EnteredUnit.PIECE,
}

const LARGE_ENTERED: Readonly<Partial<Record<BaseUnit, EnteredUnit>>> = {
  [BaseUnit.GRAM]: EnteredUnit.KILOGRAM,
  [BaseUnit.MILLILITRE]: EnteredUnit.LITRE,
}

/** The next version starts from the current one, in base units, so a change is an edit rather than a retyping. */
export function draftFrom(recipe: Recipe | null | undefined, nextKey: () => number): DraftLine[] {
  if (!recipe || recipe.lines.length === 0) return [{ key: nextKey(), ingredientId: '', quantity: '', unit: EnteredUnit.UNSPECIFIED }]
  return recipe.lines.map((line) => {
    const milli = line.quantity?.milli ?? 0n
    // The limit is on the quantity as entered: beyond it in grams or millilitres, the line was entered in kg or l.
    const large = milli > MAX_RECIPE_MILLI ? LARGE_ENTERED[line.baseUnit] : undefined
    return {
      key: nextKey(),
      ingredientId: line.ingredientId,
      quantity: formatMilli(large ? milli / 1000n : milli).replaceAll('.', ''),
      unit: large ?? BASE_ENTERED[line.baseUnit],
    }
  })
}

/** A line's unit after its ingredient changed: kept when it still fits, else the ingredient's base unit. */
export function unitFor(ingredient: Ingredient | undefined, current: EnteredUnit): EnteredUnit {
  const units = ingredient ? enteredUnitsFor(ingredient.baseUnit) : []
  return units.includes(current) ? current : (units[0] ?? EnteredUnit.UNSPECIFIED)
}

/** The problems of a draft by field (`ingredient-0`, `quantity-0`, …), and the lines to send when there are none. */
export function checkDraft(lines: readonly DraftLine[], ingredients: ReadonlyMap<string, Ingredient>) {
  const errors: Record<string, string> = {}
  const seen = new Set<string>()
  const input: { ingredientId: string; quantity: { milli: bigint }; unit: EnteredUnit }[] = []
  if (lines.length === 0) errors['lines'] = 'Công thức cần ít nhất một nguyên liệu.'
  if (lines.length > 50) errors['lines'] = 'Công thức có tối đa 50 nguyên liệu.'
  lines.forEach((line, index) => {
    const ingredient = ingredients.get(line.ingredientId)
    if (!ingredient) errors[`ingredient-${index}`] = 'Chọn nguyên liệu.'
    else if (seen.has(line.ingredientId)) errors[`ingredient-${index}`] = 'Nguyên liệu này đã có ở dòng trên.'
    seen.add(line.ingredientId)
    const milli = parseQuantity(line.quantity, MAX_RECIPE_MILLI)
    if (milli === null) errors[`quantity-${index}`] = QUANTITY_ERROR
    const unitFits = ingredient !== undefined && enteredUnitsFor(ingredient.baseUnit).includes(line.unit)
    if (ingredient && !unitFits) errors[`quantity-${index}`] = 'Chọn đơn vị của nguyên liệu.'
    if (ingredient && milli !== null && unitFits) {
      input.push({ ingredientId: line.ingredientId, quantity: { milli }, unit: line.unit })
    }
  })
  return { errors, lines: input }
}

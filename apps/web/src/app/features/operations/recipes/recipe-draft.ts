import type { Ingredient } from '@vietstar/api-client/operations/inventory'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import type { Recipe } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { enteredUnitsFor, formatMilli, MAX_RECIPE_MILLI, parseQuantity } from '../../../core/operations/values'
import { QUANTITY_ERROR } from '../shared/validation'

/** The service modes a recipe line can apply to, in the order the editor shows them. */
export const SERVICE_MODES: readonly { readonly mode: ServiceMode; readonly label: string }[] = [
  { mode: ServiceMode.DINE_IN, label: 'Tại chỗ' },
  { mode: ServiceMode.TAKEAWAY, label: 'Mang đi' },
  { mode: ServiceMode.DELIVERY, label: 'Giao hàng' },
]

const ALL_MODES: readonly ServiceMode[] = SERVICE_MODES.map(({ mode }) => mode)

/** The modes of a stored line as text: an empty list is every mode (BR-POS-034). */
export function modesText(modes: readonly ServiceMode[]): string {
  if (modes.length === 0 || ALL_MODES.every((mode) => modes.includes(mode))) return 'Mọi hình thức'
  return SERVICE_MODES.filter(({ mode }) => modes.includes(mode))
    .map(({ label }) => label)
    .join(', ')
}

/**
 * One line of a recipe being written: the ingredient, the quantity as typed, the unit it is typed in and the service
 * modes it applies to (all three ticked is every mode).
 */
export interface DraftLine {
  key: number
  ingredientId: string
  quantity: string
  unit: EnteredUnit
  modes: readonly ServiceMode[]
}

/** A line to send: the contract's RecipeLineInput. */
export interface LineInput {
  ingredientId: string
  quantity: { milli: bigint }
  unit: EnteredUnit
  serviceModes: ServiceMode[]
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

/** An empty line for every service mode. */
export function emptyLine(key: number): DraftLine {
  return { key, ingredientId: '', quantity: '', unit: EnteredUnit.UNSPECIFIED, modes: ALL_MODES }
}

/** The next version starts from the current one, in base units, so a change is an edit rather than a retyping. */
export function draftFrom(recipe: Recipe | null | undefined, nextKey: () => number): DraftLine[] {
  if (!recipe || recipe.lines.length === 0) return [emptyLine(nextKey())]
  return recipe.lines.map((line) => {
    const milli = line.quantity?.milli ?? 0n
    // The limit is on the quantity as entered: beyond it in grams or millilitres, the line was entered in kg or l.
    const large = milli > MAX_RECIPE_MILLI ? LARGE_ENTERED[line.baseUnit] : undefined
    return {
      key: nextKey(),
      ingredientId: line.ingredientId,
      quantity: formatMilli(large ? milli / 1000n : milli).replaceAll('.', ''),
      unit: large ?? BASE_ENTERED[line.baseUnit],
      modes: line.serviceModes.length > 0 ? [...line.serviceModes] : ALL_MODES,
    }
  })
}

/** A line's unit after its ingredient changed: kept when it still fits, else the ingredient's base unit. */
export function unitFor(ingredient: Ingredient | undefined, current: EnteredUnit): EnteredUnit {
  const units = ingredient ? enteredUnitsFor(ingredient.baseUnit) : []
  return units.includes(current) ? current : (units[0] ?? EnteredUnit.UNSPECIFIED)
}

/** The modes to send: none for every mode, else the chosen ones in contract order. */
function modesToSend(modes: readonly ServiceMode[]): ServiceMode[] {
  return ALL_MODES.every((mode) => modes.includes(mode)) ? [] : ALL_MODES.filter((mode) => modes.includes(mode))
}

/**
 * The problems of a draft by field (`ingredient-0`, `quantity-0`, `modes-0`, …), and the lines to send when there are
 * none. An ingredient may appear twice only for service modes that do not overlap (AC-US-POS-013-06).
 */
export function checkDraft(lines: readonly DraftLine[], ingredients: ReadonlyMap<string, Ingredient>) {
  const errors: Record<string, string> = {}
  const input: LineInput[] = []
  if (lines.length === 0) errors['lines'] = 'Công thức cần ít nhất một nguyên liệu.'
  if (lines.length > 50) errors['lines'] = 'Công thức có tối đa 50 nguyên liệu.'
  lines.forEach((line, index) => {
    const ingredient = ingredients.get(line.ingredientId)
    const overlaps = lines
      .slice(0, index)
      .some((earlier) => earlier.ingredientId === line.ingredientId && earlier.modes.some((mode) => line.modes.includes(mode)))
    if (!ingredient) errors[`ingredient-${index}`] = 'Chọn nguyên liệu.'
    else if (overlaps) errors[`ingredient-${index}`] = 'Nguyên liệu này đã có ở dòng trên cho cùng hình thức phục vụ.'
    if (line.modes.length === 0) errors[`modes-${index}`] = 'Chọn ít nhất một hình thức phục vụ.'
    const milli = parseQuantity(line.quantity, MAX_RECIPE_MILLI)
    if (milli === null) errors[`quantity-${index}`] = QUANTITY_ERROR
    const unitFits = ingredient !== undefined && enteredUnitsFor(ingredient.baseUnit).includes(line.unit)
    if (ingredient && !unitFits) errors[`quantity-${index}`] = 'Chọn đơn vị của nguyên liệu.'
    if (ingredient && milli !== null && unitFits) {
      input.push({ ingredientId: line.ingredientId, quantity: { milli }, unit: line.unit, serviceModes: modesToSend(line.modes) })
    }
  })
  return { errors, lines: input }
}

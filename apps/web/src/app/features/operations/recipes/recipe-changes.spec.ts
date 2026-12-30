import { create, type MessageInitShape } from '@bufbuild/protobuf'
import { type Ingredient, IngredientSchema } from '@vietstar/api-client/operations/inventory'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import { RecipeSchema } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { describe, expect, it } from 'vitest'
import { type RecipeChange, recipeChanges } from './recipe-changes'
import type { LineInput } from './recipe-draft'

const { DINE_IN, TAKEAWAY, DELIVERY } = ServiceMode
const INGREDIENTS = new Map<string, Ingredient>(
  [
    { id: 'beans', name: 'Cà phê hạt Robusta', baseUnit: BaseUnit.GRAM },
    { id: 'cup', name: 'Ly giấy', baseUnit: BaseUnit.PIECE },
  ].map((init) => [init.id, create(IngredientSchema, init)]),
)

type RecipeLines = MessageInitShape<typeof RecipeSchema>['lines']
const beans = (milli: bigint, serviceModes: ServiceMode[] = []) => ({
  ingredientId: 'beans',
  ingredientName: 'Cà phê hạt Robusta',
  baseUnit: BaseUnit.GRAM,
  quantity: { milli },
  serviceModes,
})
const cup = (serviceModes: ServiceMode[]) => ({
  ingredientId: 'cup',
  ingredientName: 'Ly giấy',
  baseUnit: BaseUnit.PIECE,
  quantity: { milli: 1_000n },
  serviceModes,
})
const input = (ingredientId: string, milli: bigint, unit: EnteredUnit, serviceModes: ServiceMode[] = []): LineInput => ({
  ingredientId,
  quantity: { milli },
  unit,
  serviceModes,
})

/** The changes as `changed Ingredient: detail`. */
function changes(lines: RecipeLines | null, draft: LineInput[]): string[] {
  const recipe = lines && create(RecipeSchema, { lines })
  return recipeChanges(recipe, draft, INGREDIENTS).map((change: RecipeChange) => `${change.kind} ${change.ingredient}: ${change.detail}`)
}

describe('recipeChanges', () => {
  it('finds none in the same lines, whatever their order, their units and how every mode is written', () => {
    expect(
      changes(
        [beans(18_000n, [DINE_IN, TAKEAWAY, DELIVERY]), cup([TAKEAWAY, DELIVERY])],
        [input('cup', 1_000n, EnteredUnit.PIECE, [DELIVERY, TAKEAWAY]), input('beans', 18n, EnteredUnit.KILOGRAM)],
      ),
    ).toEqual([])
  })

  it('names a quantity that changed, in the base unit it is deducted in', () => {
    expect(changes([beans(18_000n)], [input('beans', 180n, EnteredUnit.KILOGRAM)])).toEqual(['changed Cà phê hạt Robusta: 18 g → 180 g'])
    expect(changes([beans(18_000n, [TAKEAWAY])], [input('beans', 20_000n, EnteredUnit.GRAM, [TAKEAWAY])])).toEqual([
      'changed Cà phê hạt Robusta: 18 g → 20 g · Mang đi',
    ])
  })

  it('names the service modes that changed, alone or with the quantity', () => {
    expect(changes([cup([TAKEAWAY])], [input('cup', 1_000n, EnteredUnit.PIECE)])).toEqual([
      'changed Ly giấy: 1 cái · Mang đi → 1 cái · Mọi hình thức',
    ])
    expect(changes([cup([TAKEAWAY])], [input('cup', 2_000n, EnteredUnit.PIECE, [DELIVERY])])).toEqual([
      'changed Ly giấy: 1 cái · Mang đi → 2 cái · Giao hàng',
    ])
  })

  it('names changed lines first, then what came and what went', () => {
    expect(
      changes(
        [beans(18_000n), cup([TAKEAWAY])],
        [input('beans', 20_000n, EnteredUnit.GRAM, []), input('beans', 5_000n, EnteredUnit.GRAM, [])],
      ),
    ).toEqual(['changed Cà phê hạt Robusta: 18 g → 20 g', 'added Cà phê hạt Robusta: 5 g', 'removed Ly giấy: 1 cái · Mang đi'])
  })

  it('keeps two lines of one ingredient apart by their service modes', () => {
    // The dine-in line is the same; only the takeaway one changed, though it now comes first.
    expect(
      changes(
        [beans(18_000n, [DINE_IN]), beans(20_000n, [TAKEAWAY])],
        [input('beans', 22_000n, EnteredUnit.GRAM, [TAKEAWAY]), input('beans', 18_000n, EnteredUnit.GRAM, [DINE_IN])],
      ),
    ).toEqual(['changed Cà phê hạt Robusta: 20 g → 22 g · Mang đi'])
  })

  it('names every line of a first version', () => {
    expect(changes(null, [input('beans', 18_000n, EnteredUnit.GRAM), input('cup', 1_000n, EnteredUnit.PIECE, [TAKEAWAY])])).toEqual([
      'added Cà phê hạt Robusta: 18 g',
      'added Ly giấy: 1 cái · Mang đi',
    ])
  })
})

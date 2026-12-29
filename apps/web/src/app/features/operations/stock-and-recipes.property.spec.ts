import { create } from '@bufbuild/protobuf'
import { type Ingredient, IngredientSchema } from '@vietstar/api-client/operations/inventory'
import { ServiceMode } from '@vietstar/api-client/operations/orders'
import { RecipeSchema } from '@vietstar/api-client/operations/recipes'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import * as fc from 'fast-check'
import { expect, it } from 'vitest'
import { MAX_QUANTITY_MILLI, MAX_RECIPE_MILLI, toBaseMilli } from '../../core/operations/values'
import { holds } from '../../../testing/properties'
import { checkDraft, draftFrom } from './recipes/recipe-draft'
import { receiptBaseMilli, receiptUnits } from './stock/receipt-unit'

const baseUnit = fc.constantFrom(BaseUnit.GRAM, BaseUnit.MILLILITRE, BaseUnit.PIECE)

it('a receipt in packs is the packs times their size, or refused, never rounded', async () => {
  await holds(
    fc.property(
      baseUnit,
      fc.bigInt({ min: 1n, max: MAX_QUANTITY_MILLI }),
      fc.bigInt({ min: 1n, max: MAX_QUANTITY_MILLI }),
      (unit, milli, factor) => {
        const ingredient = create(IngredientSchema, {
          baseUnit: unit,
          packUnits: [{ id: 'p', name: 'Thùng', factor: { milli: factor }, active: true }],
        })
        const pack = receiptUnits(ingredient).at(-1)
        if (!pack?.pack) throw new Error('no pack')
        const base = receiptBaseMilli(milli, pack)
        // Both factors are thousandths, so the exact product is in millionths.
        const millionths: bigint = milli * factor
        if (base === null) expect(millionths % 1000n).toBeGreaterThan(0n)
        else expect(base * 1000n).toBe(millionths)
      },
    ),
  )
})

it('a published recipe opened for its next version and sent unchanged is the same recipe', async () => {
  const modes = fc.subarray([ServiceMode.DINE_IN, ServiceMode.TAKEAWAY, ServiceMode.DELIVERY])
  // A line as the server stores it: the entered quantity (within PublishRecipe's limit) in thousandths of the base unit.
  const line = fc.record({
    unit: fc.constantFrom(EnteredUnit.GRAM, EnteredUnit.KILOGRAM, EnteredUnit.MILLILITRE, EnteredUnit.LITRE, EnteredUnit.PIECE),
    milli: fc.oneof(
      fc.bigInt({ min: 1n, max: MAX_RECIPE_MILLI }),
      fc.bigInt({ min: 1n, max: 5_000n }),
      // Entered in kg or l, these are the amounts around the largest one a draft shows in g or ml.
      fc.bigInt({ min: MAX_RECIPE_MILLI / 1000n - 5n, max: MAX_RECIPE_MILLI / 1000n + 5_000n }),
    ),
    serviceModes: modes,
  })
  const BASE: Readonly<Partial<Record<EnteredUnit, BaseUnit>>> = {
    [EnteredUnit.GRAM]: BaseUnit.GRAM,
    [EnteredUnit.KILOGRAM]: BaseUnit.GRAM,
    [EnteredUnit.MILLILITRE]: BaseUnit.MILLILITRE,
    [EnteredUnit.LITRE]: BaseUnit.MILLILITRE,
  }
  await holds(
    fc.property(fc.array(line, { minLength: 1, maxLength: 50 }), (entered) => {
      const stored = entered.map(({ unit, milli, serviceModes }, index) => ({
        ingredientId: `i${index}`,
        baseUnit: BASE[unit] ?? BaseUnit.PIECE,
        quantity: { milli: toBaseMilli(milli, unit) },
        serviceModes: serviceModes.length === 3 ? [] : serviceModes,
      }))
      const ingredients = new Map<string, Ingredient>(
        stored.map(({ ingredientId: id, baseUnit: base }) => [id, create(IngredientSchema, { id, baseUnit: base })]),
      )
      let key = 0
      const { errors, lines } = checkDraft(
        draftFrom(create(RecipeSchema, { lines: stored }), () => key++),
        ingredients,
      )
      expect(errors).toEqual({})
      const sent = lines.map((each) => ({
        id: each.ingredientId,
        milli: toBaseMilli(each.quantity.milli, each.unit),
        modes: each.serviceModes,
      }))
      expect(sent).toEqual(stored.map((each) => ({ id: each.ingredientId, milli: each.quantity.milli, modes: each.serviceModes })))
    }),
  )
})

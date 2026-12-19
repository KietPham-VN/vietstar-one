import type { Ingredient, PackUnit } from '@vietstar/api-client/operations/inventory'
import { EnteredUnit } from '@vietstar/api-client/operations/values'
import { enteredUnitLabel, enteredUnitsFor, formatMilli, formatQuantity, toBaseMilli } from '../../../core/operations/values'

/**
 * A unit a receipt may be entered in: a standard unit of the ingredient (`g`, `kg`) or one of its active pack units.
 * A pack receipt is sent in the base unit with the pack unit's id; its quantity counts packs and its cost is per pack.
 */
export interface ReceiptUnit {
  readonly key: string
  readonly label: string
  readonly unit: EnteredUnit
  readonly pack?: PackUnit
}

/** The units a receipt of `ingredient` may be entered in: its standard units, then its active pack units. */
export function receiptUnits(ingredient: Ingredient | undefined): ReceiptUnit[] {
  if (!ingredient) return []
  const standard = enteredUnitsFor(ingredient.baseUnit).map((unit) => ({ key: `unit-${unit}`, label: enteredUnitLabel(unit), unit }))
  const base = standard[0]?.unit ?? EnteredUnit.UNSPECIFIED
  const packs = ingredient.packUnits
    .filter((pack) => pack.active)
    .map((pack) => ({ key: `pack-${pack.id}`, label: pack.name, unit: base, pack }))
  return [...standard, ...packs]
}

/**
 * Thousandths of the base unit that `milli` thousandths of `unit` make, as the server computes them; `null` when a pack
 * quantity times its factor needs more than three decimals, which the server refuses.
 */
export function receiptBaseMilli(milli: bigint, unit: ReceiptUnit): bigint | null {
  if (!unit.pack) return toBaseMilli(milli, unit.unit)
  const micro = milli * (unit.pack.factor?.milli ?? 0n)
  return micro % 1000n === 0n ? micro / 1000n : null
}

/**
 * The entry in the unit stock is kept in: `1,25 kg = 1.250 g`, or for a pack `Xem trước: 3 Hộp × 50 g = 150 g`. A pack's
 * factor may change before the receipt is posted, so its conversion is labelled as a preview.
 */
export function receiptSummary(milli: bigint, unit: ReceiptUnit, ingredient: Ingredient): string | undefined {
  const base = receiptBaseMilli(milli, unit)
  if (base === null) return undefined
  const total = formatQuantity(base, ingredient.baseUnit)
  if (!unit.pack) return `${formatMilli(milli)} ${unit.label} = ${total}`
  return `Xem trước: ${formatMilli(milli)} ${unit.label} × ${formatQuantity(unit.pack.factor?.milli, ingredient.baseUnit)} = ${total}`
}

/** `2026-12-18T09:30` for a `datetime-local` input, in the browser's local time. */
export function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

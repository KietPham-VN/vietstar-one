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
 * How the chosen unit converts to the one stock is kept in: `1 bịch = 500 g` until a quantity (`milli`) is typed, then
 * `1,25 kg = 1.250 g`, or for a pack `Xem trước: 2 bịch = 1.000 g (1 bịch = 500 g)`. A pack's factor may change before
 * the receipt is posted and the server computes the quantity, so its conversion is labelled as a preview. Nothing for
 * the base unit itself.
 */
export function receiptSummary(milli: bigint | null, unit: ReceiptUnit, ingredient: Ingredient): string | undefined {
  const factor = unit.pack ? (unit.pack.factor?.milli ?? 0n) : toBaseMilli(1000n, unit.unit)
  if (!unit.pack && factor === 1000n) return undefined
  const one = `1 ${unit.label} = ${formatQuantity(factor, ingredient.baseUnit)}`
  const base = milli === null || milli === 1000n ? null : receiptBaseMilli(milli, unit)
  if (milli === null || base === null) return one
  const total = `${formatMilli(milli)} ${unit.label} = ${formatQuantity(base, ingredient.baseUnit)}`
  return unit.pack ? `Xem trước: ${total} (${one})` : total
}

/** `2026-12-18T09:30`, as the date and time picker holds a moment: in the device's local time. */
export function localInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

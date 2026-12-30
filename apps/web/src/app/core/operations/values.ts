import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { trimTrailing } from '../format/text'

// Values of the operations contracts (ADR 0013): money is whole VND in bigint, quantities are thousandths and unit
// costs millionths, all scaled integers. Text is converted by string arithmetic only, never through a JavaScript
// number, so `0,018` kg is exactly 18 thousandths of a kilogram on the way to the server and back.

/** The largest received quantity the forms accept, in thousandths: a billion units, well inside the server's limit. */
export const MAX_QUANTITY_MILLI = 1_000_000_000_000n
/** The largest quantity of one recipe line, in thousandths of the entered unit (PublishRecipe's limit). */
export const MAX_RECIPE_MILLI = 1_000_000_000n
/** The largest whole-VND amount the POS forms accept (OpenShift.MaxCash). */
export const MAX_CASH_VND = 10_000_000_000n

/**
 * Parses a decimal typed with a comma (`0,018`, `1,5`, `12`) into an integer scaled by 10^`scale`. Grouping dots and
 * spaces are not accepted, so `1.500` cannot mean 1,5 by mistake. Returns `null` for anything else, for more
 * decimals than `scale` allows, and for a negative value.
 */
export function parseDecimal(text: string, scale: number): bigint | null {
  const match = /^(\d+)(?:,(\d+))?$/.exec(text.trim())
  if (!match) return null
  const whole = match[1] ?? '0'
  const fraction = match[2] ?? ''
  if (fraction.length > scale) return null
  return BigInt(whole + fraction.padEnd(scale, '0'))
}

/** A scaled integer as `vi-VN` text: grouped thousands, a decimal comma, no trailing zeros (`1.250`, `0,018`). */
export function formatDecimal(value: bigint, scale: number): string {
  const negative = value < 0n
  const digits = (negative ? -value : value).toString().padStart(scale + 1, '0')
  const whole = digits.slice(0, digits.length - scale)
  const fraction = trimTrailing(digits.slice(digits.length - scale), '0')
  const decimals = fraction ? `,${fraction}` : ''
  return `${negative ? '-' : ''}${groupThousands(whole)}${decimals}`
}

/** `1234567` as `1.234.567`. */
function groupThousands(digits: string): string {
  const groups: string[] = []
  for (let end = digits.length; end > 0; end -= 3) groups.unshift(digits.slice(Math.max(0, end - 3), end))
  return groups.join('.')
}

/** Thousandths as text (`0,018`). */
export function formatMilli(milli: bigint): string {
  return formatDecimal(milli, 3)
}

/** Parses a positive quantity in the entered unit into thousandths, up to `max`. */
export function parseQuantity(text: string, max: bigint = MAX_QUANTITY_MILLI): bigint | null {
  const milli = parseDecimal(text, 3)
  return milli !== null && milli > 0n && milli <= max ? milli : null
}

/**
 * Whole VND with `vi-VN` grouping and no currency sign (`58.000`); the column or label names the currency. A missing
 * amount (an unset proto field) is 0, as the server would send it.
 */
export function formatVnd(value: bigint | null | undefined): string {
  return formatDecimal(value ?? 0n, 0)
}

/**
 * Parses whole VND typed with or without grouping dots (`500.000`, `500000`). Returns `null` for anything else, also for
 * `0.500`, which could mean half a dong as well as five hundred, and beyond `max`.
 */
export function parseVnd(text: string, max: bigint = MAX_CASH_VND): bigint | null {
  const trimmed = text.trim()
  if (!/^[1-9]\d{0,2}(\.\d{3})+$|^\d+$/.test(trimmed)) return null
  const value = BigInt(trimmed.replaceAll('.', ''))
  return value <= max ? value : null
}

/** A unit cost per entered unit in VND (`250.000`, `12,5`) as millionths of a dong. */
export function parseUnitCost(text: string): bigint | null {
  const trimmed = text.trim()
  if (trimmed === '') return null
  const parts = trimmed.split(',')
  if (parts.length > 2) return null
  const [whole = '', fraction] = parts
  const vnd = parseVnd(whole, 1_000_000_000_000n)
  if (vnd === null) return null
  if (fraction === undefined) return vnd * 1_000_000n
  if (!/^\d{1,6}$/.test(fraction)) return null
  return vnd * 1_000_000n + BigInt(fraction.padEnd(6, '0'))
}

/** Millionths of a dong as VND text (`250.000`, `12,5`). */
export function formatUnitCost(micro: bigint): string {
  return formatDecimal(micro, 6)
}

const BASE_UNIT_LABELS: Readonly<Partial<Record<BaseUnit, string>>> = {
  [BaseUnit.UNSPECIFIED]: '',
  [BaseUnit.GRAM]: 'g',
  [BaseUnit.MILLILITRE]: 'ml',
  [BaseUnit.PIECE]: 'cái',
}

const BASE_UNIT_NAMES: Readonly<Partial<Record<BaseUnit, string>>> = {
  [BaseUnit.UNSPECIFIED]: '',
  [BaseUnit.GRAM]: 'Gam (g)',
  [BaseUnit.MILLILITRE]: 'Mi-li-lít (ml)',
  [BaseUnit.PIECE]: 'Cái',
}

const ENTERED_UNIT_LABELS: Readonly<Partial<Record<EnteredUnit, string>>> = {
  [EnteredUnit.UNSPECIFIED]: '',
  [EnteredUnit.GRAM]: 'g',
  [EnteredUnit.KILOGRAM]: 'kg',
  [EnteredUnit.MILLILITRE]: 'ml',
  [EnteredUnit.LITRE]: 'l',
  [EnteredUnit.PIECE]: 'cái',
}

/** The base units an ingredient can be created with. */
export const BASE_UNITS: readonly BaseUnit[] = [BaseUnit.GRAM, BaseUnit.MILLILITRE, BaseUnit.PIECE]

/** `g`, `ml` or `cái`. */
export function baseUnitLabel(unit: BaseUnit): string {
  return BASE_UNIT_LABELS[unit] ?? ''
}

/** `Gam (g)`: the base unit in a choice. */
export function baseUnitName(unit: BaseUnit): string {
  return BASE_UNIT_NAMES[unit] ?? ''
}

/** `kg`, `l`, … */
export function enteredUnitLabel(unit: EnteredUnit): string {
  return ENTERED_UNIT_LABELS[unit] ?? ''
}

/** The units a quantity of an ingredient may be entered in: its base unit first, then its standard multiple. */
export function enteredUnitsFor(base: BaseUnit): EnteredUnit[] {
  switch (base) {
    case BaseUnit.GRAM:
      return [EnteredUnit.GRAM, EnteredUnit.KILOGRAM]
    case BaseUnit.MILLILITRE:
      return [EnteredUnit.MILLILITRE, EnteredUnit.LITRE]
    case BaseUnit.PIECE:
      return [EnteredUnit.PIECE]
    default:
      return []
  }
}

/** How many base units one entered unit is (1000 for kg and l). */
export function unitFactor(unit: EnteredUnit): bigint {
  return unit === EnteredUnit.KILOGRAM || unit === EnteredUnit.LITRE ? 1000n : 1n
}

/** A quantity in thousandths of its entered unit, in thousandths of the base unit. */
export function toBaseMilli(milli: bigint, unit: EnteredUnit): bigint {
  return milli * unitFactor(unit)
}

/** `1.250 g`: thousandths of a base unit with its label; a missing quantity is 0. */
export function formatQuantity(milli: bigint | undefined, unit: BaseUnit): string {
  return `${formatMilli(milli ?? 0n)} ${baseUnitLabel(unit)}`
}

/** Today's business date (`YYYY-MM-DD`) in a branch's time zone; the branches of 06.1 are all UTC+07:00. */
export function businessDate(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')}`
}

/** `18/12/2026` for a business date. */
export function formatBusinessDate(date: string): string {
  const [year, month, day] = date.split('-')
  return year && month && day ? `${day}/${month}/${year}` : date
}

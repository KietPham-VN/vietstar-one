import { EnteredUnit } from '@vietstar/api-client/operations/values'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { holds } from '../../../testing/properties'
import {
  formatDecimal,
  formatUnitCost,
  formatVnd,
  MAX_CASH_VND,
  MAX_QUANTITY_MILLI,
  parseDecimal,
  parseQuantity,
  parseUnitCost,
  parseVnd,
  toBaseMilli,
} from './values'

// What a form shows must be read back as the same integer: a digit lost here is money or stock lost (ADR 0013).

describe('every amount survives its text', () => {
  it('a quantity in thousandths, typed without grouping dots', async () => {
    await holds(
      fc.property(fc.bigInt({ min: 1n, max: MAX_QUANTITY_MILLI }), (milli) => {
        const text = formatDecimal(milli, 3)
        expect(parseQuantity(text.replaceAll('.', ''))).toBe(milli)
        // Grouping dots are refused rather than read as a decimal point.
        if (text.includes('.')) expect(parseQuantity(text)).toBeNull()
      }),
    )
  })

  it('an amount in whole dong, with and without grouping dots', async () => {
    await holds(
      fc.property(fc.bigInt({ min: 0n, max: MAX_CASH_VND }), (vnd) => {
        expect(parseVnd(formatVnd(vnd))).toBe(vnd)
        expect(parseVnd(vnd.toString())).toBe(vnd)
        expect(parseVnd((vnd + MAX_CASH_VND + 1n).toString())).toBeNull()
      }),
    )
  })

  it('a unit cost in millionths of a dong', async () => {
    await holds(
      fc.property(fc.bigInt({ min: 0n, max: 10n ** 18n }), (micro) => {
        expect(parseUnitCost(formatUnitCost(micro))).toBe(micro)
      }),
    )
  })
})

describe('typed text', () => {
  // Digits and what a cashier or a pasted cell puts between them.
  const typed = fc.string({ unit: fc.constantFrom(...Array.from('0123456789.,- e+x')), maxLength: 16 })

  // Groups of any length between dots, of which only some are an amount.
  const grouped = fc
    .tuple(fc.oneof(fc.constant('0'), fc.stringMatching(/^\d{1,4}$/)), fc.array(fc.stringMatching(/^\d{2,4}$/), { maxLength: 3 }))
    .map(([first, rest]) => [first, ...rest].join('.'))

  it('is read as the amount it shows, or not at all', async () => {
    await holds(
      fc.property(typed, fc.integer({ min: 0, max: 6 }), (text, scale) => {
        const value = parseDecimal(text, scale)
        if (value === null) return
        expect(value).toBeGreaterThanOrEqual(0n)
        // The same number, whatever leading and trailing zeros were typed.
        expect(parseDecimal(formatDecimal(value, scale).replaceAll('.', ''), scale)).toBe(value)
        const [whole = '', fraction = ''] = text.trim().split(',')
        expect(value).toBe(BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, '0') || '0'))
      }),
    )
  })

  it('never makes an amount of money out of a misplaced dot', async () => {
    await holds(
      fc.property(fc.oneof(typed, grouped), (text) => {
        const value = parseVnd(text)
        if (value === null) return
        expect([formatVnd(value), value.toString()]).toContain(text.trim().replace(/^0+(?=\d)/, ''))
      }),
    )
  })
})

it('a larger unit converts without a remainder, and sums convert as their parts do', async () => {
  const milli = fc.bigInt({ min: 0n, max: MAX_QUANTITY_MILLI })
  await holds(
    fc.property(
      milli,
      milli,
      fc.constantFrom(EnteredUnit.KILOGRAM, EnteredUnit.LITRE, EnteredUnit.GRAM, EnteredUnit.PIECE),
      (a, b, unit) => {
        expect(toBaseMilli(a, unit) + toBaseMilli(b, unit)).toBe(toBaseMilli(a + b, unit))
        expect(toBaseMilli(a, unit) % toBaseMilli(1n, unit)).toBe(0n)
      },
    ),
  )
})

import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { describe, expect, it } from 'vitest'
import {
  businessDate,
  enteredUnitsFor,
  formatBusinessDate,
  formatDecimal,
  formatQuantity,
  formatUnitCost,
  formatVnd,
  MAX_RECIPE_MILLI,
  parseDecimal,
  parseQuantity,
  parseUnitCost,
  parseVnd,
  toBaseMilli,
} from './values'

describe('decimal quantities (ADR 0013)', () => {
  it('parses a decimal comma into an exact scaled integer', () => {
    expect(parseDecimal('0,018', 3)).toBe(18n)
    expect(parseDecimal('1,5', 3)).toBe(1500n)
    expect(parseDecimal('12', 3)).toBe(12000n)
    expect(parseDecimal(' 1,25 ', 3)).toBe(1250n)
    // Past Number.MAX_SAFE_INTEGER: still exact.
    expect(parseDecimal('9007199254740993', 3)).toBe(9007199254740993000n)
  })

  it('refuses grouping dots, signs, extra decimals and anything else', () => {
    for (const text of ['', '1.500', '1,2345', '-1', '1,', ',5', '1e3', '0x10', 'một']) {
      expect(parseDecimal(text, 3), text).toBeNull()
    }
  })

  it('formats scaled integers in vi-VN without trailing zeros', () => {
    expect(formatDecimal(18n, 3)).toBe('0,018')
    expect(formatDecimal(1250000n, 3)).toBe('1.250')
    expect(formatDecimal(1250500n, 3)).toBe('1.250,5')
    expect(formatDecimal(-36000n, 3)).toBe('-36')
    expect(formatDecimal(0n, 3)).toBe('0')
    expect(formatDecimal(123n, 0)).toBe('123')
    expect(formatDecimal(1234n, 0)).toBe('1.234')
    expect(formatDecimal(-1234567n, 0)).toBe('-1.234.567')
    expect(formatDecimal(123456789012345678901n, 6)).toBe('123.456.789.012.345,678901')
  })

  it('round-trips every entered quantity exactly', () => {
    for (const text of ['0,001', '0,018', '1,5', '1.250', '999.999,999']) {
      const milli = parseDecimal(text.replaceAll('.', ''), 3)
      expect(milli).not.toBeNull()
      expect(formatDecimal(milli ?? 0n, 3)).toBe(text)
    }
  })

  it('accepts only positive quantities within the limit', () => {
    expect(parseQuantity('0')).toBeNull()
    expect(parseQuantity('0,018')).toBe(18n)
    expect(parseQuantity('1.000.001', MAX_RECIPE_MILLI)).toBeNull()
    expect(parseQuantity('1000000', MAX_RECIPE_MILLI)).toBe(MAX_RECIPE_MILLI)
    expect(parseQuantity('1000000,001', MAX_RECIPE_MILLI)).toBeNull()
  })

  it('converts an entered unit to the base unit and formats it with its label', () => {
    expect(toBaseMilli(18n, EnteredUnit.KILOGRAM)).toBe(18000n)
    expect(toBaseMilli(1500n, EnteredUnit.LITRE)).toBe(1500000n)
    expect(toBaseMilli(30000n, EnteredUnit.MILLILITRE)).toBe(30000n)
    expect(formatQuantity(1250000n, BaseUnit.GRAM)).toBe('1.250 g')
    expect(formatQuantity(-60000n, BaseUnit.MILLILITRE)).toBe('-60 ml')
  })

  it('offers only units that convert to the base unit', () => {
    expect(enteredUnitsFor(BaseUnit.GRAM)).toEqual([EnteredUnit.GRAM, EnteredUnit.KILOGRAM])
    expect(enteredUnitsFor(BaseUnit.MILLILITRE)).toEqual([EnteredUnit.MILLILITRE, EnteredUnit.LITRE])
    expect(enteredUnitsFor(BaseUnit.PIECE)).toEqual([EnteredUnit.PIECE])
    expect(enteredUnitsFor(BaseUnit.UNSPECIFIED)).toEqual([])
  })
})

describe('money', () => {
  it('formats whole VND with vi-VN grouping', () => {
    expect(formatVnd(58000n)).toBe('58.000')
    expect(formatVnd(500000n)).toBe('500.000')
    expect(formatVnd(0n)).toBe('0')
  })

  it('parses whole VND with or without grouping', () => {
    expect(parseVnd('500.000')).toBe(500000n)
    expect(parseVnd('100000')).toBe(100000n)
    expect(parseVnd('0')).toBe(0n)
    for (const text of ['', '1,5', '50.00', '-1', '1 000', '0.500', '1000.000', '10.000.000.001']) expect(parseVnd(text), text).toBeNull()
  })

  it('parses a unit cost into millionths of a dong', () => {
    expect(parseUnitCost('250.000')).toBe(250000000000n)
    expect(parseUnitCost('12,5')).toBe(12500000n)
    expect(parseUnitCost('0,000001')).toBe(1n)
    expect(parseUnitCost('1,0000001')).toBeNull()
    expect(parseUnitCost('')).toBeNull()
    expect(parseUnitCost('12,5,7')).toBeNull()
    expect(formatUnitCost(12500000n)).toBe('12,5')
    expect(formatUnitCost(250000000000n)).toBe('250.000')
  })
})

describe('business date', () => {
  it('is the calendar date in the branch time zone', () => {
    // 18:30 UTC is already the next day at UTC+07:00.
    expect(businessDate('Asia/Ho_Chi_Minh', new Date('2026-12-18T18:30:00Z'))).toBe('2026-12-19')
    expect(businessDate('Asia/Ho_Chi_Minh', new Date('2026-12-18T16:59:59Z'))).toBe('2026-12-18')
    expect(formatBusinessDate('2026-12-18')).toBe('18/12/2026')
  })
})

import { create } from '@bufbuild/protobuf'
import { IngredientSchema, StockMovementSchema, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit, EnteredUnit } from '@vietstar/api-client/operations/values'
import { describe, expect, it } from 'vitest'
import { localInputValue, receiptBaseMilli, receiptSummary, receiptUnits } from './receipt-unit'
import { movementDetail } from './stock-movements'

const syrup = create(IngredientSchema, {
  id: 'g-1',
  name: 'Siro',
  baseUnit: BaseUnit.MILLILITRE,
  packUnits: [
    { id: 'p-1', name: 'Chai', factor: { milli: 750_000n }, active: true },
    { id: 'p-2', name: 'Thùng', factor: { milli: 1_500n }, active: true },
    { id: 'p-3', name: 'Can cũ', factor: { milli: 5_000_000n }, active: false },
  ],
})

describe('receipt units', () => {
  it('offers the standard units, then the active pack units in the base unit', () => {
    expect(receiptUnits(undefined)).toEqual([])
    expect(receiptUnits(syrup).map((u) => [u.key, u.label, u.unit])).toEqual([
      ['unit-3', 'ml', EnteredUnit.MILLILITRE],
      ['unit-4', 'l', EnteredUnit.LITRE],
      ['pack-p-1', 'Chai', EnteredUnit.MILLILITRE],
      ['pack-p-2', 'Thùng', EnteredUnit.MILLILITRE],
    ])
  })

  it('converts packs exactly and refuses more than three decimals', () => {
    const [ml, litre, bottle, crate] = receiptUnits(syrup)
    if (!ml || !litre || !bottle || !crate) throw new Error('units')
    expect(receiptBaseMilli(1_250n, litre)).toBe(1_250_000n)
    expect(receiptBaseMilli(3_000n, bottle)).toBe(2_250_000n)
    expect(receiptBaseMilli(1n, crate)).toBeNull()
    expect(receiptSummary(1_250n, litre, syrup)).toBe('1,25 l = 1.250 ml')
    expect(receiptSummary(3_000n, bottle, syrup)).toBe('Xem trước: 3 Chai = 2.250 ml (1 Chai = 750 ml)')
    expect(receiptSummary(2_500n, crate, syrup)).toBe('Xem trước: 2,5 Thùng = 3,75 ml (1 Thùng = 1,5 ml)')
  })

  it('shows the conversion of one unit until a quantity converts, and none for the base unit', () => {
    const [ml, litre, bottle, crate] = receiptUnits(syrup)
    if (!ml || !litre || !bottle || !crate) throw new Error('units')
    expect(receiptSummary(null, bottle, syrup)).toBe('1 Chai = 750 ml')
    expect(receiptSummary(1_000n, bottle, syrup)).toBe('1 Chai = 750 ml')
    expect(receiptSummary(1n, crate, syrup)).toBe('1 Thùng = 1,5 ml')
    expect(receiptSummary(null, litre, syrup)).toBe('1 l = 1.000 ml')
    expect(receiptSummary(5_000n, ml, syrup)).toBeUndefined()
  })

  it('writes a local time for a datetime input', () => {
    expect(localInputValue(new Date(2026, 11, 18, 9, 5))).toBe('2026-12-18T09:05')
  })
})

describe('movement detail', () => {
  const receipt = (fields: object) =>
    create(StockMovementSchema, {
      type: StockMovementType.RECEIPT,
      enteredQuantity: { milli: 3_000n },
      unitCost: { microVnd: 120_000_000n },
      reference: 'PN-1',
      ...fields,
    })

  it('shows a pack receipt as packs times the factor it kept', () => {
    const packed = receipt({ packUnitId: 'p-1', packFactor: { milli: 50_000n } })
    expect(movementDetail(packed, BaseUnit.GRAM, 'Hộp')).toBe('3 Hộp × 50 g · 120 ₫/g · PN-1')
    expect(movementDetail(packed, BaseUnit.GRAM)).toBe('3 gói × 50 g · 120 ₫/g · PN-1')
  })

  it('shows a receipt in a standard unit and a consumption', () => {
    expect(movementDetail(receipt({ enteredUnit: EnteredUnit.KILOGRAM, reference: '' }), BaseUnit.GRAM)).toBe('3 kg · 120 ₫/g')
    expect(movementDetail(create(StockMovementSchema, { type: StockMovementType.SALE_CONSUMPTION }), BaseUnit.GRAM)).toBe(
      'Pha chế món của đơn hàng',
    )
  })
})

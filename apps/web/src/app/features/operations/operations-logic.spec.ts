import { create } from '@bufbuild/protobuf'
import { DailyFiguresSchema } from '@vietstar/api-client/operations/reports'
import { describe, expect, it } from 'vitest'
import { compareCodeUnits } from '../../core/format/text'
import { figureRows } from './figures/figure-table'
import { menuItemErrors } from './menu/menu-item-create-page'
import { periodBounds } from './stock/stock-movements'

describe('menu item form', () => {
  const sizes = (...rows: [string, string][]) => rows.map(([name, price], key) => ({ key, name, price }))

  it('accepts a category, a name and priced sizes', () => {
    expect(menuItemErrors({ category: 'c', name: 'Cà phê sữa đá', single: false, sizes: sizes(['M', '29.000'], ['L', '35000']) })).toEqual(
      {},
    )
    expect(menuItemErrors({ category: 'c', name: 'Bạc xỉu', single: true, sizes: sizes(['', '0']) })).toEqual({})
  })

  it('names what is missing, duplicated or out of range', () => {
    const errors = menuItemErrors({ category: '', name: ' ', single: false, sizes: sizes(['M', '29.000'], ['m', '100.000.001']) })
    expect(Object.keys(errors).toSorted(compareCodeUnits)).toEqual(['category', 'name', 'size-name-1', 'size-price-1'])
    expect(errors['size-name-1']).toBe('Tên cỡ bị trùng.')
  })
})

describe('stock history period', () => {
  it('sends the chosen days as a half-open period in local time', () => {
    const { from, to } = periodBounds('2026-12-18', '2026-12-19')
    expect(from?.getTime()).toBe(new Date(2026, 11, 18).getTime())
    expect(to?.getTime()).toBe(new Date(2026, 11, 20).getTime())
    expect(periodBounds('', '')).toEqual({ from: undefined, to: undefined })
  })
})

describe('figure rows', () => {
  it('lists the transactions behind a total with the POS order number', () => {
    const figures = create(DailyFiguresSchema, {
      collections: [{ paymentId: 'p', orderNumber: 7n, method: 'cash', amountVnd: 58_000n }],
      servedLines: [{ lineId: 'l', orderNumber: 7n, quantity: 2, itemName: 'Cà phê sữa đá', variantName: 'M', amountVnd: 58_000n }],
    })
    expect(figureRows(figures, 'collections', 'Q1')).toMatchObject([{ order: 'Q1-0007', text: 'Tiền mặt', amount: 58_000n }])
    expect(figureRows(figures, 'served', 'Q1')[0]?.text).toMatch(/^2 × Cà phê sữa đá · M/)
  })
})

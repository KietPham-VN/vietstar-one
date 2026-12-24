import { create } from '@bufbuild/protobuf'
import { DailyFiguresSchema } from '@vietstar/api-client/operations/reports'
import { describe, expect, it } from 'vitest'
import { compareCodeUnits } from '../../core/format/text'
import { flowBars } from './figures/figure-flow'
import { figureTabs } from './figures/figure-report'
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

describe('figures layout', () => {
  it("draws the day's totals on one scale from zero, the largest at full length", () => {
    const figures = create(DailyFiguresSchema, { bookedValueVnd: 87_000n, grossSalesVnd: 58_000n, cashCollectionsVnd: 0n })
    expect(flowBars(figures).map((bar) => [bar.key, bar.amount, bar.percent])).toEqual([
      ['booked', 87_000n, 100],
      ['served', 58_000n, 66.6],
      ['collected', 0n, 0],
    ])
    expect(flowBars(create(DailyFiguresSchema, {})).every((bar) => bar.percent === 0)).toBe(true)
  })

  it('offers the drawer tab only while a shift is open, each tab with its count', () => {
    const closed = create(DailyFiguresSchema, { collections: [{ paymentId: 'p', orderNumber: 7n, method: 'cash', amountVnd: 58_000n }] })
    expect(figureTabs(closed).map((tab) => `${tab.title} (${tab.count})`)).toEqual([
      'Đơn đã tạo (0)',
      'Món đã giao (0)',
      'Tiền thu (1)',
      'Đã thu, chưa giao (0)',
      'Đã giao, chưa thu (0)',
    ])
    const open = create(DailyFiguresSchema, {
      expectedDrawerCashVnd: 500_000n,
      drawerEntries: [{ entryId: 'e', type: 'opening', amountVnd: 500_000n }],
    })
    expect(figureTabs(open).at(-1)).toMatchObject({ kind: 'drawer', count: 1 })
  })
})

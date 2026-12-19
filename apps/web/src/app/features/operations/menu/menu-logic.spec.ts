import { create } from '@bufbuild/protobuf'
import { GetMenuResponseSchema } from '@vietstar/api-client/operations/menu'
import { describe, expect, it } from 'vitest'
import { menuFixture } from '../../../../testing/operations-menu'
import { listedRows } from '../branches/branch-menu-page'
import { categoryErrors } from './category-dialog'
import { moved } from './item-modifier-groups'
import { itemEditErrors } from './menu-item-edit-page'
import { modifierGroupErrors } from './modifier-group-page'
import { selectionRule } from './modifier-groups-panel'
import { pricedRowErrors, rowChanges } from './priced-rows'

const row = (key: number, name: string, price: string, active = true, id?: string) => ({ key, id, name, price, active })

describe('menu drafts', () => {
  it('checks priced rows: names required and distinct ignoring case, prices in whole dong up to 100 million', () => {
    const rules = { prefix: 'modifier', nameMax: 60, named: true, duplicate: 'Trùng.' }
    expect(pricedRowErrors([row(0, 'Trân châu', '5.000'), row(1, 'trân châu', '100.000.001')], rules)).toEqual({
      'modifier-name-1': 'Trùng.',
      'modifier-price-1': 'Nhập giá từ 0 đến 100.000.000, ví dụ 29.000.',
    })
    expect(pricedRowErrors([row(0, '', '0')], { ...rules, optionalAlone: true })).toEqual({})
    expect(pricedRowErrors([row(0, '', '0')], rules)).toEqual({ 'modifier-name-0': 'Vui lòng nhập trường này.' })
    expect(rowChanges([row(0, ' M ', '29.000', false, 'v-1')], false)).toEqual([{ id: 'v-1', name: '', priceVnd: 29_000n, active: false }])
  })

  it('keeps one size of an item on sale and lets its only size stay unnamed', () => {
    const draft = { category: 'c-1', name: 'Bạc xỉu', sizes: [row(0, '', '30.000', true, 'v-3')] }
    expect(itemEditErrors(draft)).toEqual({})
    expect(itemEditErrors({ ...draft, sizes: [row(0, '', '30.000', false, 'v-3')] })).toEqual({ sizes: 'Giữ ít nhất một cỡ đang bán.' })
    expect(Object.keys(itemEditErrors({ ...draft, sizes: [row(0, '', '30.000'), row(1, 'L', '35.000')] }))).toEqual(['size-name-0'])
  })

  it('checks a modifier group: limits from 0 to 10, a reachable minimum, valid modifiers', () => {
    const draft = { name: 'Topping', min: '1', max: '2', modifiers: [row(0, 'Trân châu', '5.000'), row(1, 'Thạch', '6.000', false)] }
    expect(modifierGroupErrors(draft)).toEqual({})
    expect(modifierGroupErrors({ ...draft, min: '2' })).toEqual({ min: 'Số tối thiểu lớn hơn số tùy chọn đang bán.' })
    expect(modifierGroupErrors({ ...draft, min: '3', max: '2' })).toEqual({ min: 'Số tối thiểu không được lớn hơn số tối đa.' })
    expect(modifierGroupErrors({ ...draft, name: '', min: '11', max: '11' })).toEqual({
      name: 'Vui lòng nhập trường này.',
      min: 'Nhập số từ 0 đến 10.',
      max: 'Nhập số từ 1 đến 10.',
    })
  })

  it('checks a category: a name, and a position from 1 to 1000 when editing', () => {
    expect(categoryErrors({ name: 'Cà phê', position: '' }, false)).toEqual({})
    expect(categoryErrors({ name: 'Cà phê', position: '1001' }, true)).toEqual({ position: 'Nhập số từ 1 đến 1000.' })
    expect(categoryErrors({ name: ' ', position: '3' }, true)).toEqual({ name: 'Vui lòng nhập trường này.' })
  })

  it('moves an item group within the list', () => {
    expect(moved(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b'])
    expect(moved(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c'])
    expect(moved(['a', 'b', 'c'], 1, 5)).toEqual(['a', 'c', 'b'])
  })

  it('states how many modifiers a group takes', () => {
    expect(selectionRule(1, 1)).toBe('Chọn đúng 1')
    expect(selectionRule(0, 3)).toBe('Không bắt buộc, tối đa 3')
    expect(selectionRule(1, 3)).toBe('Chọn 1 đến 3')
  })
})

describe('branch menu values', () => {
  it('prices each listed size at the branch price, otherwise the default, and skips unknown items', () => {
    const menu = create(GetMenuResponseSchema, menuFixture())
    const rows = listedRows(menu, {
      items: [
        { itemId: 'i-1', soldOut: true },
        { itemId: 'gone', soldOut: false },
      ],
      prices: [{ variantId: 'v-2', priceVnd: 37_000n }],
    })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: 'i-1', category: 'Cà phê', soldOut: true, active: true })
    expect(rows[0]?.sizes.map((size) => [size.id, size.effectiveVnd, size.branchVnd])).toEqual([
      ['v-1', 29_000n, undefined],
      ['v-2', 37_000n, 37_000n],
    ])
    expect(listedRows(undefined, { items: [{ itemId: 'i-1', soldOut: false }], prices: [] })).toEqual([])
  })
})

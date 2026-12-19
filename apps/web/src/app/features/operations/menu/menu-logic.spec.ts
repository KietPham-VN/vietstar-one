import { create } from '@bufbuild/protobuf'
import { BranchMenuListingSizeSchema } from '@vietstar/api-client/operations/menu'
import { describe, expect, it } from 'vitest'
import { priceTarget } from '../branches/branch-menu-items'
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
  it('prices a size at the branch price when it has one, and names the size with its item', () => {
    const size = { variantId: 'v-1', name: 'M', active: true, defaultPriceVnd: 29_000n, branchPriceVnd: 32_000n }
    expect(priceTarget('b-1', 'Cà phê sữa', create(BranchMenuListingSizeSchema, size))).toEqual({
      branchId: 'b-1',
      variantId: 'v-1',
      label: 'Cà phê sữa · M',
      defaultVnd: 29_000n,
      branchVnd: 32_000n,
    })
    const only = create(BranchMenuListingSizeSchema, { variantId: 'v-3', name: '', active: true, defaultPriceVnd: 30_000n })
    expect(priceTarget('b-1', 'Bạc xỉu', only)).toMatchObject({ label: 'Bạc xỉu', branchVnd: undefined })
  })
})

import { describe, expect, it } from 'vitest'
import { actionLabel, detailFields, OPERATIONS_AUDIT } from './audit-detail'

const ITEM = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee01'
const GONE = '0193f1c2-7a5e-7c11-9d1a-5be0c0ffee02'

describe('operational audit detail', () => {
  it('names every action it offers and calls an unknown one "khác"', () => {
    const actions = OPERATIONS_AUDIT.groups.flatMap((group) => group.actions)
    expect(actions).toHaveLength(40)
    expect(new Set(actions.map((entry) => entry.action)).size).toBe(actions.length)
    expect(new Set(actions.map((entry) => entry.label)).size).toBe(actions.length)
    expect(actionLabel('operations.menu_variant.updated')).toBe('Sửa cỡ món')
    expect(actionLabel('operations.future.thing')).toBe('Hành động khác')
  })

  it('shows an identifier by the name the server sent, never the identifier', () => {
    const names = { [ITEM]: 'Cà phê sữa' }
    expect(detailFields(JSON.stringify({ itemId: ITEM, orderId: GONE }), names)).toEqual([
      { label: 'Món', value: 'Cà phê sữa' },
      { label: 'Đơn', value: 'Không tìm thấy' },
    ])
    expect(detailFields(JSON.stringify({ categoryId: { before: GONE, after: ITEM } }), names)).toEqual([
      { label: 'Danh mục', value: 'Không tìm thấy → Cà phê sữa' },
    ])
  })

  it('shows amounts, flags, units and changes in words', () => {
    expect(
      detailFields(
        JSON.stringify({ amount: 58000, soldOut: { before: false, after: true }, baseUnit: 'millilitre', kind: 'semi_finished' }),
      ),
    ).toEqual([
      { label: 'Số tiền', value: '58.000 ₫' },
      { label: 'Hết hàng', value: 'Không → Có' },
      { label: 'Đơn vị', value: 'ml' },
      { label: 'Loại', value: 'Bán thành phẩm' },
    ])
    // The server leaves out the empty side of a change: a branch price set for the first time, then removed.
    expect(detailFields(JSON.stringify({ price: { after: 45000 } }))).toEqual([{ label: 'Giá', value: '— → 45.000 ₫' }])
    expect(detailFields(JSON.stringify({ price: { before: 45000 } }))).toEqual([{ label: 'Giá', value: '45.000 ₫ → —' }])
    expect(detailFields(JSON.stringify({ active: true, quantity: 1500, name: 'Cà phê sữa', code: null, baseUnit: 'future' }))).toEqual([
      { label: 'Hoạt động', value: 'Có' },
      { label: 'Số lượng', value: '1.500' },
      { label: 'Tên', value: 'Cà phê sữa' },
      { label: 'Mã', value: '—' },
      { label: 'Đơn vị', value: 'Khác' },
    ])
    expect(detailFields('[1]')).toEqual([])
  })

  it('never shows a field name it does not know, and nothing for unreadable detail', () => {
    expect(detailFields(JSON.stringify({ futureThing: 3 }))).toEqual([{ label: 'Thông tin khác', value: '3' }])
    expect(detailFields('')).toEqual([])
    expect(detailFields('not json')).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { actionLabel, detailFields, detailSummary, OPERATIONS_AUDIT } from './audit-detail'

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

  it('does not name the object of the record again, but keeps what changed about it', () => {
    const names = { [ITEM]: 'Cà phê sữa' }
    const labels = (detail: object, object: string) => detailFields(JSON.stringify(detail), names, object).map((field) => field.label)
    expect(labels({ itemId: ITEM, name: 'M', price: 29000 }, 'Cà phê sữa · M')).toEqual(['Giá'])
    expect(labels({ code: 'Q1', name: 'Quận 1', address: '1 Lê Lợi' }, 'Q1 · Quận 1')).toEqual(['Địa chỉ'])
    expect(labels({ name: { before: 'Sữa', after: 'Cà phê sữa' }, quantity: 2 }, 'Cà phê sữa')).toEqual(['Tên', 'Số lượng'])
    // A number is never a name, and without an object nothing is one.
    expect(labels({ quantity: 2 }, '2')).toEqual(['Số lượng'])
    expect(labels({ name: '' }, '')).toEqual(['Tên'])
  })

  it('keeps a unit that the name of the object happens to contain', () => {
    const detail = JSON.stringify({ name: 'Sữa · ml', baseUnit: 'millilitre' })
    expect(detailFields(detail, {}, 'Sữa · ml')).toEqual([{ label: 'Đơn vị', value: 'ml' }])
  })

  it('names another object that is called the same, and leaves out the identifier of the object itself', () => {
    const labels = (detail: object, objectId: string) =>
      detailFields(JSON.stringify(detail), { c1: 'Cà phê', m1: 'Cà phê' }, 'Cà phê', objectId).map((field) => field.label)
    expect(labels({ name: 'Cà phê', categoryId: 'c1' }, ITEM)).toEqual(['Danh mục'])
    expect(labels({ modifierId: 'm1', version: 2 }, 'm1')).toEqual(['Phiên bản'])
  })

  it('sums up a record: what changed first, nothing empty or zero', () => {
    const detail = { itemId: ITEM, modifiers: 0, code: null, soldOut: false, price: { before: 0, after: 45000 } }
    expect(detailSummary(JSON.stringify(detail), { [ITEM]: 'Bạc xỉu' }, 'M')).toEqual([
      { label: 'Giá', value: '0 ₫ → 45.000 ₫' },
      { label: 'Món', value: 'Bạc xỉu' },
      { label: 'Hết hàng', value: 'Không' },
    ])
    expect(detailSummary('')).toEqual([])
  })

  it('never shows a field name it does not know, and nothing for unreadable detail', () => {
    expect(detailFields(JSON.stringify({ futureThing: 3 }))).toEqual([{ label: 'Thông tin khác', value: '3' }])
    expect(detailFields('')).toEqual([])
    expect(detailFields('not json')).toEqual([])
  })
})

import { describe, expect, it } from 'vitest'
import { dayRangeProblem } from './day-range'
import { nextSort, sortKey, sortOf } from './sort'

const COLUMNS = [
  { key: 'name', label: 'Tên' },
  { key: 'updated_at', label: 'Cập nhật' },
]

describe('list order', () => {
  it('takes only the columns of the list, in either direction', () => {
    expect(sortOf(COLUMNS, 'name')).toBe('name')
    expect(sortOf(COLUMNS, '-updated_at')).toBe('-updated_at')
    expect(sortOf(COLUMNS, '--name', '-updated_at')).toBe('-updated_at')
    expect(sortOf(COLUMNS, 'email')).toBe('')
    expect(sortOf(COLUMNS, undefined, 'name')).toBe('name')
    expect(sortKey('-name')).toBe('name')
  })

  it('goes from ascending to descending to the list’s own order', () => {
    expect(['', 'name', '-name', 'updated_at'].map((sort) => nextSort('name', sort))).toEqual(['name', '-name', '', 'name'])
    // The list's own order is this column: it only turns around.
    expect(['-updated_at', 'updated_at', 'name'].map((sort) => nextSort('updated_at', sort, '-updated_at'))).toEqual([
      'updated_at',
      '',
      'updated_at',
    ])
    expect(['name', '-name'].map((sort) => nextSort('name', sort, 'name'))).toEqual(['-name', ''])
  })
})

describe('day range', () => {
  it('accepts open and one-day periods and explains an impossible or reversed one', () => {
    for (const [from, to] of [
      ['', ''],
      ['2026-12-20', ''],
      ['', '2026-12-20'],
      ['2026-12-20', '2026-12-20'],
    ] as const) {
      expect(dayRangeProblem(from, to)).toBe('')
    }
    expect(dayRangeProblem('2026-12-21', '2026-12-20')).toBe('“Từ ngày” phải trước hoặc trùng “Đến ngày”.')
    expect(dayRangeProblem('2026-02-31', '')).toBe('Ngày không hợp lệ. Hãy chọn lại ngày.')
    expect(dayRangeProblem('', 'yesterday')).toBe('Ngày không hợp lệ. Hãy chọn lại ngày.')
  })
})

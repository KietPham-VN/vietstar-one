import { describe, expect, it } from 'vitest'
import { compareCodeUnits, trimTrailing } from './text'

describe('trimTrailing', () => {
  it('removes only the trailing run of the given characters', () => {
    expect(trimTrailing('https://vietstar.example///', '/')).toBe('https://vietstar.example')
    expect(trimTrailing('a-b--', '-')).toBe('a-b')
    expect(trimTrailing('Máy xay, cũ.; ', ',.;: ')).toBe('Máy xay, cũ')
    expect(trimTrailing('---', '-')).toBe('')
    expect(trimTrailing('', '-')).toBe('')
    expect(trimTrailing('abc', '-')).toBe('abc')
  })

  it('stays fast on a long run that is not at the end', () => {
    const text = `${'/'.repeat(100_000)}x`
    expect(trimTrailing(text, '/')).toBe(text)
  })
})

describe('compareCodeUnits', () => {
  it('sorts by code unit, as the default sort does, not by locale', () => {
    const codes = ['operations.branches.read', 'operations.branch_menu.manage', 'a_b', 'a.b', 'B', 'a', 'Đ', 'd', 'a']
    expect(codes.toSorted(compareCodeUnits)).toEqual([
      'B',
      'a',
      'a',
      'a.b',
      'a_b',
      'd',
      'operations.branch_menu.manage',
      'operations.branches.read',
      'Đ',
    ])
  })
})

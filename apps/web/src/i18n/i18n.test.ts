import { describe, expect, it } from 'vitest'
import { en } from './en'
import { i18n } from './index'
import { vi } from './vi'

function flatten(value: object, prefix = ''): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (child !== null && typeof child === 'object') {
      for (const [k, v] of flatten(child, path)) out.set(k, v)
    } else {
      out.set(path, child)
    }
  }
  return out
}

describe('i18n resources', () => {
  it('has identical key sets in Vietnamese and English', () => {
    expect([...flatten(en).keys()].sort()).toEqual([...flatten(vi).keys()].sort())
  })

  it('has non-empty strings and matching interpolation variables', () => {
    const viFlat = flatten(vi)
    const enFlat = flatten(en)
    const vars = (s: unknown) => [...String(s).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
    for (const [key, value] of viFlat) {
      expect(typeof value, key).toBe('string')
      expect(String(value).length, key).toBeGreaterThan(0)
      expect(vars(enFlat.get(key)), key).toEqual(vars(value))
    }
  })

  it('defaults to Vietnamese', () => {
    expect(i18n.language).toBe('vi')
    expect(i18n.options.fallbackLng).toEqual(['vi'])
  })
})

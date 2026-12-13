import i18next from 'i18next'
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

const PLURAL = /_(zero|one|two|few|many|other)$/

/** Keys without plural suffixes, each with the plural forms it has. */
function pluralBases(flat: Map<string, unknown>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const key of flat.keys()) {
    const form = PLURAL.exec(key)?.[1]
    const base = form ? key.slice(0, -form.length - 1) : key
    const forms = out.get(base) ?? []
    if (form) forms.push(form)
    out.set(base, forms)
  }
  return out
}

describe('i18n resources', () => {
  it('has identical key sets in Vietnamese and English, apart from plural forms', () => {
    expect([...pluralBases(flatten(en)).keys()].sort()).toEqual([...pluralBases(flatten(vi)).keys()].sort())
  })

  it('has exactly the plural forms each language needs', () => {
    for (const [language, resource] of [['vi', vi], ['en', en]] as const) {
      const needed = [...new Intl.PluralRules(language).resolvedOptions().pluralCategories].sort()
      for (const [base, forms] of pluralBases(flatten(resource))) {
        if (forms.length) expect(forms.sort(), `${language} ${base}`).toEqual(needed)
      }
    }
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
    for (const [key, value] of enFlat) {
      expect(String(value).length, key).toBeGreaterThan(0)
      expect(vars(value), key).toEqual(vars(viFlat.get(key.replace(PLURAL, '_other'))))
    }
  })

  it('counts in English and Vietnamese (D7)', async () => {
    const t = async (language: 'vi' | 'en') => {
      const instance = i18next.createInstance()
      await instance.init({ lng: language, resources: { [language]: { translation: language === 'vi' ? vi : en } } })
      return instance.t.bind(instance) as (key: string, options: { count: number }) => string
    }
    const english = await t('en')
    expect(english('catalog.list.resultCount', { count: 1 })).toBe('1 product on this page')
    expect(english('catalog.list.resultCount', { count: 2 })).toBe('2 products on this page')
    expect(english('ui.audit.resultCount', { count: 50 })).toBe('50 records on this page')
    expect(english('ui.sessions.count', { count: 1 })).toBe('1 active session')
    const vietnamese = await t('vi')
    expect(vietnamese('ui.audit.resultCount', { count: 1 })).toBe('1 bản ghi trên trang này')
    expect(vietnamese('ui.users.resultCount', { count: 3 })).toBe('3 người dùng trên trang này')
  })

  it('defaults to Vietnamese', () => {
    expect(i18n.language).toBe('vi')
    expect(i18n.options.fallbackLng).toEqual(['vi'])
  })
})

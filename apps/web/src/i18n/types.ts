import type { vi } from './vi'

/**
 * Same keys as the Vietnamese resource, with any string as each value.
 * Counted strings use i18next plural suffixes. Vietnamese has one plural
 * category (`_other`); another language adds the categories its plural rules
 * need, such as English `_one` (i18n.test.ts checks them).
 */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : Widen<T[K]> } & PluralForms<T>
type PluralCategory = 'zero' | 'one' | 'two' | 'few' | 'many'
type PluralForms<T> = { [K in keyof T as K extends `${infer Base}_other` ? `${Base}_${PluralCategory}` : never]?: string }

export type TranslationShape = Widen<typeof vi>

export const LANGUAGES = ['vi', 'en'] as const
export type Language = (typeof LANGUAGES)[number]

import type { vi } from './vi'

/** Same keys as the Vietnamese resource, with any string as each value. */
type Widen<T> = { [K in keyof T]: T[K] extends string ? string : Widen<T[K]> }

export type TranslationShape = Widen<typeof vi>

export const LANGUAGES = ['vi', 'en'] as const
export type Language = (typeof LANGUAGES)[number]

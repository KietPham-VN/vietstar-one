import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { type Language, LANGUAGES, type TranslationShape } from './types'
import { vi } from './vi'

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation'
    resources: { translation: typeof vi }
  }
}

// Only the language preference is persisted; never credentials.
export const LANGUAGE_STORAGE_KEY = 'vietstar.language'
export const DEFAULT_LANGUAGE = 'vi' satisfies Language

function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as readonly string[]).includes(value)
}

function storedLanguage(): Language {
  try {
    const value = globalThis.localStorage?.getItem(LANGUAGE_STORAGE_KEY)
    return isLanguage(value) ? value : DEFAULT_LANGUAGE
  } catch {
    return DEFAULT_LANGUAGE
  }
}

/**
 * Vietnamese ships with the entry chunk; other dictionaries load on first use,
 * so most visitors never download them.
 */
const LOADERS: Record<Exclude<Language, typeof DEFAULT_LANGUAGE>, () => Promise<TranslationShape>> = {
  en: () => import('./en').then((module) => module.en),
}

export const i18n = i18next.createInstance()

void i18n.use(initReactI18next).init({
  resources: { vi: { translation: vi } },
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...LANGUAGES],
  interpolation: { escapeValue: false },
  initAsync: false,
  returnNull: false,
})

function syncDocumentLanguage(language: string) {
  if (typeof document !== 'undefined') document.documentElement.lang = language
}
syncDocumentLanguage(i18n.language)
i18n.on('languageChanged', syncDocumentLanguage)

/** Makes the dictionary for `language` available; Vietnamese always is. */
export async function loadLanguage(language: Language): Promise<void> {
  if (language === DEFAULT_LANGUAGE || i18n.hasResourceBundle(language, 'translation')) return
  i18n.addResourceBundle(language, 'translation', await LOADERS[language]())
}

export async function changeLanguage(language: Language): Promise<void> {
  try {
    globalThis.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    // Storage may be unavailable (private mode); the choice still applies now.
  }
  await loadLanguage(language)
  await i18n.changeLanguage(language)
}

/**
 * Resolves once the stored language is active. The app renders after it, so
 * an English reader never sees a Vietnamese first paint. If the dictionary
 * cannot be loaded the interface stays in Vietnamese.
 */
export const i18nReady: Promise<void> = (async () => {
  const language = storedLanguage()
  if (language === DEFAULT_LANGUAGE) return
  try {
    await loadLanguage(language)
    await i18n.changeLanguage(language)
  } catch {
    // Keep the default language.
  }
})()

export { isLanguage }

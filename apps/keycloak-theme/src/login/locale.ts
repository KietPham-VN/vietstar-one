import type { KcContext } from './KcContext'

/**
 * Vietstar One is Vietnamese only (fixed `vi`, no language selector). The realm
 * is configured with `vi` as its only and default locale; this keeps the
 * client-rendered strings Vietnamese even if a realm was left with another
 * locale. Server-rendered messages follow the realm locale, so the realm
 * setting stays required.
 */
export function forceVietnamese<T extends KcContext>(kcContext: T): T {
  return {
    ...kcContext,
    locale: {
      ...(kcContext.locale ?? { supported: [] }),
      currentLanguageTag: 'vi',
      supported: [],
    },
  }
}

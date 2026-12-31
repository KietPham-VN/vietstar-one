import { DOCUMENT, inject, InjectionToken } from '@angular/core'

/**
 * The website's Google Analytics measurement id, empty where the environment sets none. The browser reads the tag the
 * renderer wrote (src/analytics-tag.ts); the renderer itself reads its environment (server-analytics-id.ts).
 */
export const ANALYTICS_ID = new InjectionToken<string>('ANALYTICS_ID', {
  providedIn: 'root',
  factory: () => inject(DOCUMENT).querySelector<HTMLMetaElement>('meta[name="vietstar-analytics"]')?.content ?? '',
})

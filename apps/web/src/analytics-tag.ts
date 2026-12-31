/**
 * The Google Analytics measurement id an environment set (VIETSTAR_ANALYTICS_ID), or nothing, the default everywhere: the
 * website then has no banner, no privacy page, no code of Google and the strict Content-Security-Policy. Anything that
 * is no measurement id switches nothing on and never stops the site.
 */
export function analyticsId(env: Record<string, string | undefined>): string {
  const id = env['VIETSTAR_ANALYTICS_ID'] ?? ''
  return /^G-[A-Z0-9]{4,20}$/.test(id) ? id : ''
}

/** Tells the pages in the browser (app/core/analytics/analytics-id.ts). Data, not a script. */
export function analyticsTag(id: string): string {
  return id === '' ? '' : `<meta name="vietstar-analytics" content="${id}">`
}

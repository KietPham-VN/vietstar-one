/**
 * The tag that switches browser telemetry on (app/core/telemetry/telemetry-settings.ts), or nothing. It is data in the
 * page, not a script, so the Content-Security-Policy does not change, and no extra request asks for the setting. A share
 * has as many digits as Terraform passes on; a value that is no share measures nothing, and never stops the site.
 */
export function telemetryTag(env: Record<string, string | undefined>): string {
  const sample = env['VIETSTAR_BROWSER_TELEMETRY_SAMPLE'] ?? ''
  if (sample === '') return ''
  const share = /^[\d.]+$/.test(sample) ? Number(sample) : Number.NaN
  if (share > 0 && share <= 1) {
    const release = env['VIETSTAR_RELEASE'] ?? ''
    return `<meta name="vietstar-telemetry" content="${sample};${/^[\w.-]{1,60}$/.test(release) ? release : 'unknown'}">`
  }
  if (share !== 0) console.warn('Browser telemetry is off: VIETSTAR_BROWSER_TELEMETRY_SAMPLE must be a number between 0 and 1')
  return ''
}

/** The page with the tag at the end of its head. */
export function withTelemetryTag(html: string, tag: string): string {
  // A function, so nothing in the tag is read as a replacement pattern.
  return tag === '' ? html : html.replace('</head>', () => `${tag}</head>`)
}

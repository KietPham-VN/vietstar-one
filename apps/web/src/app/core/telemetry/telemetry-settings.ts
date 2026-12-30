/**
 * What the web renderer tells the pages when an environment collects browser telemetry, from the tag of
 * src/telemetry-tag.ts, `<meta name="vietstar-telemetry" content="0.25;sha-1a2b3c4">`: the share of page views that
 * measure themselves, and the release the page came from. The renderer checks both, and the server checks every report.
 * Without the tag, the default everywhere, the share is empty and nothing is measured. In the browser only.
 */
export function telemetrySettings(): string[] {
  return (document.querySelector<HTMLMetaElement>('meta[name="vietstar-telemetry"]')?.content ?? '').split(';')
}

/**
 * What the web renderer tells the pages when an environment collects browser telemetry: the tag of src/telemetry-tag.ts,
 * `<meta name="vietstar-telemetry" content="0.25;sha-1a2b3c4">`, with the share of page views that measure themselves
 * and the release the page came from. The renderer checks both, and the server checks every report. Without the tag, the
 * default everywhere, nothing is measured.
 */
export interface TelemetrySettings {
  sample: number
  release: string
}

export function telemetrySettings(document: Document): TelemetrySettings | undefined {
  const [sample, release] = document.querySelector<HTMLMetaElement>('meta[name="vietstar-telemetry"]')?.content.split(';') ?? []
  return release ? { sample: Number(sample), release } : undefined
}

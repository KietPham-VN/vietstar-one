/**
 * Short, human-readable device summary from a User-Agent string, e.g.
 * "Edge 131 · Windows". Display only: the sessions page shows the raw value on demand.
 */
export function describeUserAgent(userAgent: string): { browser: string; os: string } | null {
  if (!userAgent) return null
  const browser = describeBrowser(userAgent)
  const os = describeOs(userAgent)
  if (!browser && !os) return null
  return { browser: browser ?? userAgent.split(/[\s/]/, 1)[0] ?? '', os }
}

function describeBrowser(userAgent: string): string | null {
  return (
    match(userAgent, /Edg\/(\d+)/, 'Edge') ??
    match(userAgent, /OPR\/(\d+)/, 'Opera') ??
    match(userAgent, /Firefox\/(\d+)/, 'Firefox') ??
    match(userAgent, /Chrome\/(\d+)/, 'Chrome') ??
    safari(userAgent) ??
    match(userAgent, /^([A-Za-z][\w.-]*)\/(\d+)/, null)
  )
}

/** `Version/17 … Safari/605`: the version token counts only with a Safari token after it. */
function safari(userAgent: string): string | null {
  const version = /Version\/(\d+)/.exec(userAgent)
  if (!version || !userAgent.includes('Safari', version.index + version[0].length)) return null
  return `Safari ${version[1] ?? ''}`
}

function describeOs(userAgent: string): string {
  if (userAgent.includes('Windows')) return 'Windows'
  if (userAgent.includes('Android')) return 'Android'
  if (/iPhone|iPad|iOS/.test(userAgent)) return 'iOS'
  if (/Mac OS X|Macintosh/.test(userAgent)) return 'macOS'
  if (userAgent.includes('Linux')) return 'Linux'
  return ''
}

function match(value: string, pattern: RegExp, name: string | null): string | null {
  const found = pattern.exec(value)
  if (!found) return null
  return name ? `${name} ${found[1] ?? ''}` : `${found[1] ?? ''} ${found[2] ?? ''}`
}

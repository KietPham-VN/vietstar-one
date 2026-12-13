/**
 * Short, human-readable device summary from a User-Agent string, e.g.
 * "Edge 131 · Windows". Display only: the raw value stays available as a tooltip.
 */
export function describeUserAgent(userAgent: string): { browser: string; os: string } | null {
  if (!userAgent) return null
  const browser =
    match(userAgent, /Edg\/(\d+)/, 'Edge') ??
    match(userAgent, /OPR\/(\d+)/, 'Opera') ??
    match(userAgent, /Firefox\/(\d+)/, 'Firefox') ??
    match(userAgent, /Chrome\/(\d+)/, 'Chrome') ??
    match(userAgent, /Version\/(\d+).*Safari/, 'Safari') ??
    match(userAgent, /^([A-Za-z][\w.-]*)\/(\d+)/, null)
  const os = userAgent.includes('Windows')
    ? 'Windows'
    : userAgent.includes('Android')
      ? 'Android'
      : /iPhone|iPad|iOS/.test(userAgent)
        ? 'iOS'
        : /Mac OS X|Macintosh/.test(userAgent)
          ? 'macOS'
          : userAgent.includes('Linux')
            ? 'Linux'
            : ''
  if (!browser && !os) return null
  return { browser: browser ?? userAgent.split(/[\s/]/, 1)[0] ?? '', os }
}

function match(value: string, pattern: RegExp, name: string | null): string | null {
  const found = value.match(pattern)
  if (!found) return null
  return name ? `${name} ${found[1] ?? ''}` : `${found[1] ?? ''} ${found[2] ?? ''}`
}

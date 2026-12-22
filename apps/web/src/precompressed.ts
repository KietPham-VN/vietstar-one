import type { RequestHandler } from 'express'
import { readdirSync } from 'node:fs'

const CONTENT_TYPES: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
}

/** The copies `scripts/precompress.ts` writes, in the order the renderer prefers them. */
const ENCODINGS = [
  { name: 'br', suffix: '.br' },
  { name: 'gzip', suffix: '.gz' },
] as const

/** True when `Accept-Encoding` names the coding (or `*`) without refusing it (`q=0`). */
export function accepts(header: string | undefined, coding: string): boolean {
  let wildcard = false
  for (const part of (header ?? '').toLowerCase().split(',')) {
    const [name, ...parameters] = part.split(';').map((piece) => piece.trim())
    const quality = parameters.find((parameter) => parameter.startsWith('q='))
    const allowed = quality === undefined || Number(quality.slice(2)) > 0
    if (name === coding) return allowed
    if (name === '*') wildcard = allowed
  }
  return wildcard
}

/**
 * Serves the build's precompressed copies: a request for `main-ABC.js` from a browser that accepts Brotli is
 * rewritten to `main-ABC.js.br`, with the script's own content type, for the static handler that follows. A file
 * without copies, or a client that accepts neither coding, passes through unchanged. The edge proxy leaves an
 * answer that already has a `Content-Encoding` alone.
 */
export function precompressed(root: string): RequestHandler {
  const copies = new Set<string>()
  try {
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (ENCODINGS.some((encoding) => name.endsWith(encoding.suffix))) copies.add(`/${name.replaceAll('\\', '/')}`)
    }
  } catch {
    // No build directory (unit tests, a partial build): nothing is precompressed.
  }
  return (req, res, next) => {
    const type = CONTENT_TYPES[/\.([a-z]+)$/.exec(req.path)?.[1] ?? '']
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !type || !copies.has(`${req.path}${ENCODINGS[1].suffix}`)) {
      next()
      return
    }
    // The answer depends on the header whichever copy is sent, the plain file included.
    res.vary('Accept-Encoding')
    const encoding = ENCODINGS.find(
      (candidate) => accepts(req.headers['accept-encoding'], candidate.name) && copies.has(`${req.path}${candidate.suffix}`),
    )
    if (encoding) {
      res.setHeader('Content-Encoding', encoding.name)
      res.setHeader('Content-Type', type)
      const query = req.url.indexOf('?')
      req.url = query < 0 ? `${req.url}${encoding.suffix}` : `${req.url.slice(0, query)}${encoding.suffix}${req.url.slice(query)}`
    }
    next()
  }
}

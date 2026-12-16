import { createHash } from 'node:crypto'

/**
 * The Content-Security-Policy of a rendered page, as the Rust server sent it: scripts only from this origin plus the
 * exact inline scripts of this document (Angular's event-replay contract), named by their SHA-256. JSON islands
 * (`ng-state`, structured data) are data, not scripts, and need no entry. Styles keep 'unsafe-inline': Angular and
 * NG-ZORRO write component styles inline.
 */
export function contentSecurityPolicy(html: string): string {
  const hashes = new Set<string>()
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi)) {
    const attributes = match[1] ?? ''
    const body = match[2] ?? ''
    if (/\bsrc\s*=/i.test(attributes) || body.trim() === '') continue
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attributes)?.[1]?.toLowerCase()
    if (type && type !== 'text/javascript' && type !== 'module') continue
    hashes.add(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`)
  }
  return [
    "default-src 'self'",
    `script-src 'self'${[...hashes].map((h) => ` ${h}`).join('')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

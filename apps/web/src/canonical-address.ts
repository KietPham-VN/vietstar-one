import type { NextFunction, Request, Response } from 'express'
import { trimTrailing } from './app/core/format/text'

const SAME_ORIGIN = 'https://same-origin.invalid'

/**
 * One address per page, as the Rust server had: `/products/abc/?ref=x` moves to `/products/abc?ref=x`. Leading
 * slashes and backslashes collapse to one, and the target is resolved against a fixed origin: anything that would
 * leave it (such as `//evil.example/`) is not redirected at all.
 */
export function canonicalAddress(
  req: Pick<Request, 'path' | 'originalUrl'>,
  res: Pick<Response, 'setHeader' | 'redirect'>,
  next: NextFunction,
): void {
  const path = (trimTrailing(req.path, '/') || '/').replace(/^[/\\]+/, '/')
  const query = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : ''
  const target = new URL(path + query, SAME_ORIGIN)
  if (req.path.length <= 1 || !req.path.endsWith('/') || target.origin !== SAME_ORIGIN) {
    next()
    return
  }
  res.setHeader('Cache-Control', 'no-cache')
  res.redirect(301, target.pathname + target.search)
}

import { inject, type Provider, REQUEST } from '@angular/core'
import { trimTrailing } from '../format/text'
import { PUBLIC_ORIGIN } from './document-meta'

/**
 * The public origin during server rendering: `VIETSTAR_PUBLIC_URL` when the
 * deployment sets it (as the legacy renderer did), otherwise the origin of
 * the request Caddy forwarded.
 */
export function providePublicOrigin(): Provider {
  return {
    provide: PUBLIC_ORIGIN,
    useFactory: () => {
      const configured = process.env['VIETSTAR_PUBLIC_URL']?.trim()
      if (configured) return trimTrailing(configured, '/')
      const request = inject(REQUEST, { optional: true })
      return request ? new URL(request.url).origin : 'http://localhost'
    },
  }
}

import { DOCUMENT, inject, Injector, type Provider } from '@angular/core'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { SessionExpiry } from '../session/session-expiry'
import { API_TRANSPORT } from './api-transport'
import { CsrfToken } from './csrf'
import { createAppInterceptors, DEFAULT_TIMEOUT_MS, sameOriginFetch } from './transport'

/** gRPC-Web on this origin, with the CSRF, session-activity and session-expiry interceptors. */
export function provideBrowserTransport(): Provider {
  return {
    provide: API_TRANSPORT,
    useFactory: () => {
      const injector = inject(Injector)
      const origin = inject(DOCUMENT).location.origin
      return createGrpcWebTransport({
        baseUrl: origin,
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
        fetch: sameOriginFetch,
        // Read lazily: the session-expiry handling needs the router and the query cache, which need the transport.
        interceptors: createAppInterceptors(inject(CsrfToken), () => {
          injector.get(SessionExpiry).expired()
        }),
      })
    },
  }
}

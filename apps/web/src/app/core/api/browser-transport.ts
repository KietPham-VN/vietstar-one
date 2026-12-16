import { DOCUMENT, inject, type Provider } from '@angular/core'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { API_TRANSPORT, SESSION_HOOKS } from './api-transport'
import { CsrfToken } from './csrf'
import { createAppInterceptors, DEFAULT_TIMEOUT_MS, sameOriginFetch } from './transport'

/** gRPC-Web on this origin, with the CSRF, session-activity and session-expiry interceptors. */
export function provideBrowserTransport(): Provider {
  return {
    provide: API_TRANSPORT,
    useFactory: () =>
      createGrpcWebTransport({
        baseUrl: inject(DOCUMENT).location.origin,
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
        fetch: sameOriginFetch,
        interceptors: createAppInterceptors(inject(CsrfToken), inject(SESSION_HOOKS)),
      }),
  }
}

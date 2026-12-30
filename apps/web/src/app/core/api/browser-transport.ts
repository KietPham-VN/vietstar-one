import { DOCUMENT, inject, type Provider } from '@angular/core'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { API_TRANSPORT, SESSION_HOOKS } from './api-transport'
import { CsrfToken } from './csrf'
import { createAppInterceptors, DEFAULT_TIMEOUT_MS, lazyInterceptor, sameOriginFetch } from './transport'

/** Angular's build constant: `false` in a production build, where everything behind it is removed. */
declare const ngDevMode: boolean | undefined

/** gRPC-Web on this origin, with the application's interceptor (CSRF, session, telemetry). */
export function provideBrowserTransport(): Provider {
  return {
    provide: API_TRANSPORT,
    useFactory: () => {
      const interceptors = createAppInterceptors(inject(CsrfToken), inject(SESSION_HOOKS))
      // The development call log, innermost so it times each call on the wire. Angular's own guard: the build folds it to
      // a constant, so a production build has neither the interceptor nor the module.
      if (typeof ngDevMode === 'undefined' || ngDevMode) {
        interceptors.push(lazyInterceptor(async () => (await import('./rpc-debug')).createRpcDebugInterceptor()))
      }
      return createGrpcWebTransport({
        baseUrl: inject(DOCUMENT).location.origin,
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
        fetch: sameOriginFetch,
        interceptors,
      })
    },
  }
}

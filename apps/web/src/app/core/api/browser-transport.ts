import { DOCUMENT, inject, type Provider } from '@angular/core'
import type { Interceptor } from '@connectrpc/connect'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { API_TRANSPORT, SESSION_HOOKS } from './api-transport'
import { CsrfToken } from './csrf'
import { failedCallInterceptor } from '../telemetry/telemetry'
import { createAppInterceptors, DEFAULT_TIMEOUT_MS, lazyInterceptor, sameOriginFetch } from './transport'

/** Angular's build constant: `false` in a production build, where everything behind it is removed. */
declare const ngDevMode: boolean | undefined

/**
 * The development call log (rpc-debug.ts), innermost so it times each call on
 * the wire. Behind `ngDevMode`: a production build has neither the
 * interceptor nor the module.
 */
function debugInterceptors(): Interceptor[] {
  // Angular's own guard: the build folds it to a constant, which drops the import with the branch.
  if (typeof ngDevMode === 'undefined' || ngDevMode) {
    return [lazyInterceptor(async () => (await import('./rpc-debug')).createRpcDebugInterceptor())]
  }
  return []
}

/** gRPC-Web on this origin, with the CSRF, session-activity, session-expiry and failed-call interceptors. */
export function provideBrowserTransport(): Provider {
  return {
    provide: API_TRANSPORT,
    useFactory: () =>
      createGrpcWebTransport({
        baseUrl: inject(DOCUMENT).location.origin,
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
        fetch: sameOriginFetch,
        interceptors: [failedCallInterceptor, ...createAppInterceptors(inject(CsrfToken), inject(SESSION_HOOKS)), ...debugInterceptors()],
      }),
  }
}

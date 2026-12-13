import type { Provider } from '@angular/core'
import { createGrpcWebTransport } from '@connectrpc/connect-node'
import { API_TRANSPORT } from './api-transport'
import { DEFAULT_TIMEOUT_MS, publicOnlyInterceptor } from './transport'

/** Internal address of the API for server-side rendering (never the public origin, never with cookies). */
export function apiInternalUrl(): string {
  return process.env['VIETSTAR_API_INTERNAL_URL'] || 'http://127.0.0.1:8000'
}

/**
 * Server-side rendering's transport: gRPC-Web from Node to the internal API
 * address. It carries no cookie or header of the visitor's request and
 * refuses every service but the public ones.
 */
export function provideServerTransport(): Provider {
  return {
    provide: API_TRANSPORT,
    useFactory: () =>
      createGrpcWebTransport({
        baseUrl: apiInternalUrl(),
        httpVersion: '1.1',
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
        interceptors: [publicOnlyInterceptor],
      }),
  }
}

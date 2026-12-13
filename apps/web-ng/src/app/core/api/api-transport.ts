import { InjectionToken } from '@angular/core'
import type { Transport } from '@connectrpc/connect'

/**
 * The Connect transport every RPC goes through. The browser configuration
 * provides gRPC-Web over same-origin fetch with the session interceptors
 * (browser-transport.ts); the server configuration provides a Node transport
 * to the internal API address that can call the public services only
 * (server-transport.ts).
 */
export const API_TRANSPORT = new InjectionToken<Transport>('API_TRANSPORT')

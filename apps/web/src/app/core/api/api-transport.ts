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

/**
 * What the browser transport reports to the session handling. `core/session`
 * provides it (`provideSessionHooks`), so `core/api` never imports the session
 * code that itself calls the API.
 */
export interface SessionHooks {
  /** A session-bound call failed with Code.Unauthenticated: the session expired or was revoked. */
  unauthenticated(): void
  /** A call reached the server with this tab's session and restarted its idle timer. */
  used(): void
}

export const SESSION_HOOKS = new InjectionToken<SessionHooks>('SESSION_HOOKS')

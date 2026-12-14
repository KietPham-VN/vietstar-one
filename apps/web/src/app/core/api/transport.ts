import { Code, ConnectError, type Interceptor, type Transport } from '@connectrpc/connect'
import { recordSessionActivity } from '../session/session-activity'
import { CSRF_HEADER, type CsrfToken } from './csrf'

/**
 * Services that need no session: the public website's catalog and the
 * health ping. Their Unauthenticated (should one ever occur) never starts the
 * session-expiry handling, and they are the only services the server-side
 * renderer may call.
 */
export const PUBLIC_SERVICES: ReadonlySet<string> = new Set([
  'vietstar.catalog.v1.PublicCatalogService',
  'vietstar.system.v1.SystemService',
])

const AUTH_SERVICE = 'vietstar.identity.v1.AuthService'

/** Deadline of an ordinary call. */
export const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Deadline of a photograph upload: up to 10 MB over a slow connection, plus up
 * to 30 s the server may wait for a processing slot.
 */
export const UPLOAD_TIMEOUT_MS = 120_000

/**
 * Sends the in-memory CSRF token as `x-vietstar-csrf` on every call once it is
 * known, and captures the token returned by GetCurrentUser. (The credential
 * RPCs that also returned one are deprecated: Keycloak owns sign-in.)
 */
function createCsrfInterceptor(csrf: CsrfToken): Interceptor {
  return (next) => async (req) => {
    const token = csrf.get()
    if (token) req.header.set(CSRF_HEADER, token)
    const res = await next(req)
    // Matched by name, so the public website's bundle does not carry the identity schemas.
    if (!res.stream && req.service.typeName === AUTH_SERVICE && req.method.name === 'GetCurrentUser') {
      const message: object = res.message
      if ('csrfToken' in message && typeof message.csrfToken === 'string' && message.csrfToken) csrf.set(message.csrfToken)
    }
    return res
  }
}

/** Invokes `onUnauthenticated` when a non-public call fails because the session is missing or expired. */
function createSessionExpiryInterceptor(onUnauthenticated: () => void): Interceptor {
  return (next) => async (req) => {
    try {
      return await next(req)
    } catch (error) {
      if (!PUBLIC_SERVICES.has(req.service.typeName) && ConnectError.from(error).code === Code.Unauthenticated) {
        onUnauthenticated()
      }
      throw error
    }
  }
}

/**
 * Errors that may never have reached the server, or that the server returned
 * without a valid session; such a call did not restart the session's idle timer.
 */
const SESSION_UNTOUCHED = new Set([Code.Unauthenticated, Code.Unavailable, Code.DeadlineExceeded, Code.Canceled, Code.Unknown])

/**
 * Records session activity after every call the server answered while this
 * tab holds a session (the CSRF token, captured by the inner interceptor, says
 * so), so the expiry watch knows when the idle timeout can run out. Counting a
 * call that did not touch the session only delays that check.
 */
function createSessionActivityInterceptor(csrf: CsrfToken): Interceptor {
  return (next) => async (req) => {
    try {
      const res = await next(req)
      if (csrf.get()) recordSessionActivity()
      return res
    } catch (error) {
      if (csrf.get() && !SESSION_UNTOUCHED.has(ConnectError.from(error).code)) recordSessionActivity()
      throw error
    }
  }
}

export function createAppInterceptors(csrf: CsrfToken, onUnauthenticated: () => void): Interceptor[] {
  return [createSessionExpiryInterceptor(onUnauthenticated), createSessionActivityInterceptor(csrf), createCsrfInterceptor(csrf)]
}

/**
 * Server-side rendering may call the public services only: no cookie or
 * session is ever forwarded, and a staff call is refused before it leaves.
 */
export const publicOnlyInterceptor: Interceptor = (next) => async (req) => {
  if (!PUBLIC_SERVICES.has(req.service.typeName)) {
    throw new ConnectError(`${req.service.typeName} is not available during server rendering`, Code.PermissionDenied)
  }
  return next(req)
}

/**
 * Names the public origin the renderer serves. The API accepts public gRPC-Web
 * calls only from a trusted Origin (its CSRF rule for browsers); server-side
 * rendering is a first-party client of that origin and carries no cookie.
 */
export function originInterceptor(origin: string): Interceptor {
  return (next) => async (req) => {
    req.header.set('origin', origin)
    return next(req)
  }
}

/**
 * The same transport (and interceptors) with a different deadline for every
 * unary call that does not set its own.
 */
export function withDeadline(transport: Transport, timeoutMs: number): Transport {
  return {
    unary: (method, signal, callTimeoutMs, header, input, contextValues) =>
      transport.unary(method, signal, callTimeoutMs ?? timeoutMs, header, input, contextValues),
    stream: (method, signal, callTimeoutMs, header, input, contextValues) =>
      transport.stream(method, signal, callTimeoutMs ?? timeoutMs, header, input, contextValues),
  }
}

/** Same-origin only: the HttpOnly session cookie is sent by the browser and is never readable by this code. */
export const sameOriginFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, { ...init, credentials: 'same-origin' })

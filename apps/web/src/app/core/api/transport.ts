import { Code, ConnectError, type Interceptor } from '@connectrpc/connect'
import type { SessionHooks } from './api-transport'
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
function createSessionActivityInterceptor(csrf: CsrfToken, used: () => void): Interceptor {
  return (next) => async (req) => {
    try {
      const res = await next(req)
      if (csrf.get()) used()
      return res
    } catch (error) {
      if (csrf.get() && !SESSION_UNTOUCHED.has(ConnectError.from(error).code)) used()
      throw error
    }
  }
}

export function createAppInterceptors(csrf: CsrfToken, session: SessionHooks): Interceptor[] {
  return [
    createSessionExpiryInterceptor(() => {
      session.unauthenticated()
    }),
    createSessionActivityInterceptor(csrf, () => {
      session.used()
    }),
    createCsrfInterceptor(csrf),
  ]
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

/** Same-origin only: the HttpOnly session cookie is sent by the browser and is never readable by this code. */
export const sameOriginFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, { ...init, credentials: 'same-origin' })

/** `pending`, or a rejection with the signal's reason as soon as `signal` aborts; `pending` itself is left running. */
function unlessAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      reject(signal.reason as Error)
    }
    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    pending.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', abort)
    })
  })
}

/**
 * An optional interceptor whose code is loaded on first use, so a module only
 * some builds need (the development call log) is not part of the others.
 * Calls made before it loaded wait for it, but no longer than their own
 * signal allows. A load that fails never fails a call: the call goes on
 * without the interceptor and the next call tries the load again.
 */
export function lazyInterceptor(load: () => Promise<Interceptor>): Interceptor {
  let loaded: Promise<Interceptor | undefined> | undefined
  return (next) => async (req) => {
    loaded ??= load().catch(() => {
      loaded = undefined
      return undefined
    })
    const interceptor = await unlessAborted(loaded, req.signal)
    return interceptor ? interceptor(next)(req) : next(req)
  }
}

import { isMessage } from '@bufbuild/protobuf'
import { Code, ConnectError, type Interceptor, type Transport } from '@connectrpc/connect'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { ChangePasswordResponseSchema, GetCurrentUserResponseSchema, LoginResponseSchema } from '@vietstar/api-client/identity/auth'
import { CSRF_HEADER, getCsrfToken, setCsrfToken } from './csrf'
import { recordSessionActivity } from './session-activity'

const AUTH_SERVICE = 'vietstar.identity.v1.AuthService'

/**
 * Methods whose Unauthenticated error describes the submitted credentials or
 * token rather than an expired session. They never trigger the global
 * session-expiry handling.
 */
const CREDENTIAL_METHODS = new Set(['Login', 'ChangePassword', 'RequestPasswordReset', 'CompletePasswordReset', 'ActivateAccount'])

/**
 * Sends the in-memory CSRF token as `x-vietstar-csrf` on every call once it is
 * known, and captures the token returned by Login, GetCurrentUser and
 * ChangePassword.
 */
const csrfInterceptor: Interceptor = (next) => async (req) => {
  const token = getCsrfToken()
  if (token) {
    req.header.set(CSRF_HEADER, token)
  }
  const res = await next(req)
  if (!res.stream) {
    const message = res.message
    if (
      isMessage(message, LoginResponseSchema) ||
      isMessage(message, GetCurrentUserResponseSchema) ||
      isMessage(message, ChangePasswordResponseSchema)
    ) {
      if (message.csrfToken) {
        setCsrfToken(message.csrfToken)
      }
    }
  }
  return res
}

/** Invokes `onUnauthenticated` when a call fails because the session is missing or expired. */
function createSessionExpiryInterceptor(onUnauthenticated: () => void): Interceptor {
  return (next) => async (req) => {
    try {
      return await next(req)
    } catch (error) {
      const isCredentialCall = req.service.typeName === AUTH_SERVICE && CREDENTIAL_METHODS.has(req.method.name)
      if (!isCredentialCall && ConnectError.from(error).code === Code.Unauthenticated) {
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
const sessionActivityInterceptor: Interceptor = (next) => async (req) => {
  try {
    const res = await next(req)
    if (getCsrfToken()) recordSessionActivity()
    return res
  } catch (error) {
    if (getCsrfToken() && !SESSION_UNTOUCHED.has(ConnectError.from(error).code)) recordSessionActivity()
    throw error
  }
}

export function createAppInterceptors(onUnauthenticated: () => void): Interceptor[] {
  return [createSessionExpiryInterceptor(onUnauthenticated), sessionActivityInterceptor, csrfInterceptor]
}

// Same-origin only: the HttpOnly session cookie is sent by the browser and is
// never readable by this code.
const sameOriginFetch: typeof globalThis.fetch = (input, init) => globalThis.fetch(input, { ...init, credentials: 'same-origin' })

/** Deadline of an ordinary call. */
const DEFAULT_TIMEOUT_MS = 15_000

/**
 * Deadline of a photograph upload: up to 10 MB over a slow connection, plus up
 * to 30 s the server may wait for a processing slot.
 */
export const UPLOAD_TIMEOUT_MS = 120_000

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

export function createAppTransport(onUnauthenticated: () => void) {
  return createGrpcWebTransport({
    baseUrl: window.location.origin,
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    fetch: sameOriginFetch,
    interceptors: createAppInterceptors(onUnauthenticated),
  })
}

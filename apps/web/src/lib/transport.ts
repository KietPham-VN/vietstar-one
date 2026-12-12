import { isMessage } from '@bufbuild/protobuf'
import { Code, ConnectError, type Interceptor } from '@connectrpc/connect'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import {
  ChangePasswordResponseSchema,
  GetCurrentUserResponseSchema,
  LoginResponseSchema,
} from '@vietstar/api-client/identity/auth'
import { CSRF_HEADER, getCsrfToken, setCsrfToken } from './csrf'

const AUTH_SERVICE = 'vietstar.identity.v1.AuthService'

/**
 * Methods whose Unauthenticated error describes the submitted credentials or
 * token rather than an expired session. They never trigger the global
 * session-expiry handling.
 */
const CREDENTIAL_METHODS = new Set([
  'Login',
  'ChangePassword',
  'RequestPasswordReset',
  'CompletePasswordReset',
  'ActivateAccount',
])

/**
 * Sends the in-memory CSRF token as `x-vietstar-csrf` on every call once it is
 * known, and captures the token returned by Login, GetCurrentUser and
 * ChangePassword.
 */
export const csrfInterceptor: Interceptor = (next) => async (req) => {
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
export function createSessionExpiryInterceptor(onUnauthenticated: () => void): Interceptor {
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

export function createAppInterceptors(onUnauthenticated: () => void): Interceptor[] {
  return [createSessionExpiryInterceptor(onUnauthenticated), csrfInterceptor]
}

// Same-origin only: the HttpOnly session cookie is sent by the browser and is
// never readable by this code.
const sameOriginFetch: typeof globalThis.fetch = (input, init) =>
  globalThis.fetch(input, { ...init, credentials: 'same-origin' })

export function createAppTransport(onUnauthenticated: () => void) {
  return createGrpcWebTransport({
    baseUrl: window.location.origin,
    defaultTimeoutMs: 15_000,
    fetch: sameOriginFetch,
    interceptors: createAppInterceptors(onUnauthenticated),
  })
}

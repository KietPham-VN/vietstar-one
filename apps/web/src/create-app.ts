import type { Transport } from '@connectrpc/connect'
import { QueryClient } from '@tanstack/react-query'
import type { RouterHistory } from '@tanstack/react-router'
import { shouldRetry } from './lib/errors'
import { announceSessionEvent } from './lib/session-broadcast'
import { createSessionExpiryHandlers } from './lib/session-expiry'
import { createAppTransport } from './lib/transport'
import { type AppRouter, createAppRouter } from './router'

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: 15_000 },
      mutations: { retry: false },
    },
  })
}

export interface AppInstance {
  router: AppRouter
  queryClient: QueryClient
  transport: Transport
  /** The session-expiry handling, run on every Code.Unauthenticated. */
  handleSessionExpired: () => void
  /** Leaves to the sign-in page, without coming back, when another tab signs out. */
  handleSignedOutElsewhere: () => void
}

export interface CreateAppOptions {
  history?: RouterHistory
  /** Builds the transport; it must install the interceptors from createAppInterceptors. */
  makeTransport?: (onUnauthenticated: () => void) => Transport
}

/**
 * Wires the QueryClient, transport and router together. The session-expiry
 * handler needs the router, which needs the transport, so the handler reads
 * the router lazily.
 */
export function createApp({ history, makeTransport = createAppTransport }: CreateAppOptions = {}): AppInstance {
  const queryClient = createQueryClient()
  let router: AppRouter | undefined
  const handlers = createSessionExpiryHandlers({
    queryClient,
    getLocation: () => ({
      pathname: router?.state.location.pathname ?? '/',
      href: router?.state.location.href ?? '/',
    }),
    navigateToLogin: (redirect, expired) =>
      router?.navigate({ to: '/login', search: { redirect, expired: expired || undefined }, replace: true }),
    announceExpired: () => announceSessionEvent('expired'),
  })
  const transport = makeTransport(handlers.expired)
  router = createAppRouter({ queryClient, transport, history })
  return {
    router,
    queryClient,
    transport,
    handleSessionExpired: handlers.expired,
    handleSignedOutElsewhere: handlers.signedOutElsewhere,
  }
}

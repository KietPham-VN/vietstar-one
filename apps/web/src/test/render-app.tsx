import type { MessageInitShape } from '@bufbuild/protobuf'
import { type ConnectRouter, createRouterTransport } from '@connectrpc/connect'
import { createMemoryHistory } from '@tanstack/react-router'
import { render } from '@testing-library/react'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import type { GetCurrentUserResponseSchema, SessionLifetimeSchema } from '@vietstar/api-client/identity/auth'
import { AppRoot } from '../app-root'
import { type AppInstance, createApp } from '../create-app'
import { createAppInterceptors } from '../lib/transport'

/** Creates the real app (router, QueryClient, interceptors) over an in-memory mocked backend. */
export function createTestApp(path: string, routes: (router: ConnectRouter) => void): AppInstance {
  return createApp({
    history: createMemoryHistory({ initialEntries: [path] }),
    makeTransport: (onUnauthenticated) =>
      createRouterTransport(routes, { transport: { interceptors: createAppInterceptors(onUnauthenticated) } }),
  })
}

export function renderApp(app: AppInstance) {
  return render(<AppRoot app={app} />)
}

export function currentUser(
  permissionCodes: string[],
  scopeKind: ScopeKind = ScopeKind.GLOBAL,
  session?: MessageInitShape<typeof SessionLifetimeSchema>,
): MessageInitShape<typeof GetCurrentUserResponseSchema> {
  return {
    user: { id: 'u-1', username: 'admin', email: 'admin@example.test', displayName: 'Admin', status: UserStatus.ACTIVE, version: 1n },
    permissions: permissionCodes.map((code) => ({ code, scope: { kind: scopeKind } })),
    csrfToken: 'csrf-from-me',
    session,
  }
}

import { screen } from '@testing-library/react'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../i18n/vi'
import { clearCsrfToken } from '../../lib/csrf'
import { P } from '../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../test/render-app'

function appWith(path: string, codes: string[], scopeKind?: ScopeKind) {
  return createTestApp(path, (router) => {
    router.service(AuthService, { getCurrentUser: () => currentUser(codes, scopeKind) })
    router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
  })
}

describe('AppShell navigation', () => {
  beforeEach(() => clearCsrfToken())

  it('hides the Users nav item without identity.users.read', async () => {
    renderApp(appWith('/dashboard', []))

    expect((await screen.findAllByRole('link', { name: viText.nav.dashboard })).length).toBeGreaterThan(0)
    expect(screen.queryAllByRole('link', { name: viText.nav.users })).toHaveLength(0)
    expect(screen.queryByText(viText.nav.administration)).not.toBeInTheDocument()
  })

  it('shows the Users nav item with a global identity.users.read grant', async () => {
    renderApp(appWith('/dashboard', [P.usersRead]))

    expect((await screen.findAllByRole('link', { name: viText.nav.users })).length).toBeGreaterThan(0)
    expect(screen.queryAllByRole('link', { name: viText.nav.audit })).toHaveLength(0)
  })

  it('does not treat a non-global grant as holding the permission', async () => {
    renderApp(appWith('/dashboard', [P.usersRead], ScopeKind.BRANCH))

    await screen.findAllByRole('link', { name: viText.nav.dashboard })
    expect(screen.queryAllByRole('link', { name: viText.nav.users })).toHaveLength(0)
  })

  it('shows the permission-denied state on a gated route', async () => {
    renderApp(appWith('/admin/users', []))

    expect(await screen.findByTestId('permission-denied')).toBeInTheDocument()
    expect(screen.getByText(viText.states.permissionDeniedTitle)).toBeInTheDocument()
  })
})

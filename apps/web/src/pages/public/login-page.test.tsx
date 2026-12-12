import { Code, ConnectError } from '@connectrpc/connect'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../i18n/vi'
import { clearCsrfToken, getCsrfToken } from '../../lib/csrf'
import { createTestApp, currentUser, renderApp } from '../../test/render-app'

async function submitLogin(identifier: string, password: string) {
  fireEvent.change(await screen.findByLabelText(viText.auth.login.identifier), { target: { value: identifier } })
  fireEvent.change(screen.getByLabelText(viText.auth.login.password), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: viText.auth.login.submit }))
}

describe('LoginPage', () => {
  beforeEach(() => clearCsrfToken())

  it('shows the generic invalid-credentials message on Unauthenticated', async () => {
    const app = createTestApp('/login', (router) => {
      router.service(AuthService, {
        login: () => {
          throw new ConnectError('invalid credentials', Code.Unauthenticated)
        },
      })
    })
    renderApp(app)

    await submitLogin('admin', 'wrong password!')

    expect(await screen.findByText(viText.auth.login.invalidCredentials)).toBeInTheDocument()
    expect(screen.getByLabelText(viText.auth.login.password)).toHaveValue('')
    expect(app.router.state.location.pathname).toBe('/login')
  })

  it('shows the throttling message on ResourceExhausted', async () => {
    const app = createTestApp('/login', (router) => {
      router.service(AuthService, {
        login: () => {
          throw new ConnectError('too many attempts', Code.ResourceExhausted)
        },
      })
    })
    renderApp(app)

    await submitLogin('admin', 'wrong password!')

    expect(await screen.findByText(viText.auth.login.throttled)).toBeInTheDocument()
    expect(screen.queryByText(viText.auth.login.invalidCredentials)).not.toBeInTheDocument()
  })

  it('clears cached data, keeps the CSRF token in memory and follows a safe redirect', async () => {
    const app = createTestApp('/login?redirect=%2Fprofile', (router) => {
      router.service(AuthService, {
        login: () => ({ user: { id: 'u-1', username: 'admin' }, csrfToken: 'csrf-login' }),
        getCurrentUser: () => currentUser([]),
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    app.queryClient.setQueryData(['previous-user-data'], 'secret')
    renderApp(app)

    await submitLogin('admin', 'correct horse battery')

    await waitFor(() => expect(app.router.state.location.pathname).toBe('/profile'))
    expect(app.queryClient.getQueryData(['previous-user-data'])).toBeUndefined()
    expect(getCsrfToken()).toBeDefined()
  })

  it('ignores redirects to other origins', async () => {
    const app = createTestApp('/login?redirect=%2F%2Fevil.example', (router) => {
      router.service(AuthService, {
        login: () => ({ user: { id: 'u-1', username: 'admin' }, csrfToken: 'csrf-login' }),
        getCurrentUser: () => currentUser([]),
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    renderApp(app)

    await submitLogin('admin', 'correct horse battery')

    await waitFor(() => expect(app.router.state.location.href).toBe('/dashboard'))
  })
})

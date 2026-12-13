import { Code, ConnectError } from '@connectrpc/connect'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import { clearCsrfToken, getCsrfToken } from '../../lib/csrf'
import { P } from '../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../test/render-app'

async function submitLogin(identifier: string, password: string) {
  fireEvent.change(await screen.findByLabelText('Tên đăng nhập hoặc email'), { target: { value: identifier } })
  fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: password } })
  fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }))
}

describe('LoginPage', () => {
  beforeEach(() => clearCsrfToken())

  it('uses Vietnamese and has no language control even with an old English preference', async () => {
    localStorage.setItem('vietstar.language', 'en')
    try {
      renderApp(createTestApp('/login', () => {}))
      expect(await screen.findByRole('heading', { name: 'Đăng nhập' })).toBeInTheDocument()
      expect(screen.queryByRole('combobox', { name: /Ngôn ngữ|Language/ })).not.toBeInTheDocument()
    } finally {
      localStorage.removeItem('vietstar.language')
    }
  })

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

    expect(await screen.findByText('Thông tin đăng nhập không đúng.')).toBeInTheDocument()
    expect(screen.getByLabelText('Mật khẩu')).toHaveValue('')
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

    expect(await screen.findByText('Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ít phút.')).toBeInTheDocument()
    expect(screen.queryByText('Thông tin đăng nhập không đúng.')).not.toBeInTheDocument()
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

  it('keeps the destination after a failed attempt and returns there, with query and fragment, on the next', async () => {
    let attempts = 0
    const app = createTestApp('/login?redirect=%2Fadmin%2Fusers%3Fq%3Dan%23results&expired=true', (router) => {
      router.service(AuthService, {
        login: () => {
          attempts += 1
          if (attempts === 1) throw new ConnectError('invalid credentials', Code.Unauthenticated)
          return { user: { id: 'u-1', username: 'admin' }, csrfToken: 'csrf-login' }
        },
        getCurrentUser: () => currentUser([P.usersRead]),
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    renderApp(app)
    expect(await screen.findByTestId('session-expired')).toHaveTextContent('Phiên làm việc đã hết hạn')

    await submitLogin('admin', 'wrong password!')
    expect(await screen.findByText('Thông tin đăng nhập không đúng.')).toBeInTheDocument()
    expect(app.router.state.location.search).toMatchObject({ redirect: '/admin/users?q=an#results' })

    fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'correct horse battery' } })
    fireEvent.click(screen.getByRole('button', { name: 'Đăng nhập' }))

    await waitFor(() => expect(app.router.state.location.pathname).toBe('/admin/users'))
    expect(app.router.state.location.search).toEqual({ q: 'an' })
    expect(app.router.state.location.hash).toBe('results')
  })

  it('goes to the staff home page when the new session may not open the preserved page', async () => {
    const app = createTestApp('/login?redirect=%2Fadmin%2Faudit', (router) => {
      router.service(AuthService, {
        login: () => ({ user: { id: 'u-2', username: 'staff' }, csrfToken: 'csrf-login' }),
        getCurrentUser: () => currentUser([]),
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    renderApp(app)

    await submitLogin('staff', 'correct horse battery')

    await waitFor(() => expect(app.router.state.location.href).toBe('/dashboard'))
  })

  it('tells the other tabs about the sign-in', async () => {
    const app = createTestApp('/login', (router) => {
      router.service(AuthService, {
        login: () => ({ user: { id: 'u-1', username: 'admin' }, csrfToken: 'csrf-login' }),
        getCurrentUser: () => currentUser([]),
      })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    const otherTab = new BroadcastChannel('vietstar.session')
    const messages = vi.fn()
    otherTab.addEventListener('message', (event) => messages(event.data))
    renderApp(app)

    await submitLogin('admin', 'correct horse battery')

    await waitFor(() => expect(messages).toHaveBeenCalledWith({ type: 'signed-in' }))
    otherTab.close()
  })

  it('continues to the preserved page when the user signs in from another tab', async () => {
    const app = createTestApp('/login?redirect=%2Fprofile%23password&expired=true', (router) => {
      router.service(AuthService, { getCurrentUser: () => currentUser([]) })
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    renderApp(app)
    await screen.findByRole('heading', { name: 'Đăng nhập' })

    const otherTab = new BroadcastChannel('vietstar.session')
    otherTab.postMessage({ type: 'signed-in' })

    await waitFor(() => expect(app.router.state.location.href).toBe('/profile#password'))
    otherTab.close()
  })
})

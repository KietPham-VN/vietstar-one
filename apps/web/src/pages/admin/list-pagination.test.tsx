import { Code, ConnectError } from '@connectrpc/connect'
import { fireEvent, screen, within } from '@testing-library/react'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { UserService } from '@vietstar/api-client/identity/users'
import { SystemService } from '@vietstar/api-client/system'
import { beforeEach, describe, expect, it } from 'vitest'
import { vi as viText } from '../../i18n/vi'
import { clearCsrfToken } from '../../lib/csrf'
import { P } from '../../lib/permissions'
import { createTestApp, currentUser, renderApp } from '../../test/render-app'

/**
 * Audit defect D5: a failed next-page load must not advance the page. The
 * current records, cursor and filters stay, an error with Retry appears,
 * and Retry then shows the next page.
 */

/** Serves page 1, fails page 2 `failures` times, then serves it. */
function pagedBackend(failures = 1) {
  const calls: string[] = []
  let left = failures
  function page<T>(pageToken: string, first: T[], second: T[]) {
    calls.push(pageToken)
    if (pageToken === '') return { items: first, nextPageToken: 'cursor-2' }
    if (pageToken !== 'cursor-2') throw new ConnectError('unexpected cursor', Code.InvalidArgument)
    // Internal is not retried automatically (Unavailable would be, see shouldRetry).
    if (left-- > 0) throw new ConnectError('backend failed', Code.Internal)
    return { items: second, nextPageToken: '' }
  }
  return { calls, page }
}

function pagerOf(): HTMLElement {
  return screen.getByRole('navigation', { name: viText.ui.pagination.page })
}

async function failThenRetry(firstRow: string, secondRow: string) {
  expect(await screen.findByText(firstRow)).toBeInTheDocument()
  fireEvent.click(within(pagerOf()).getByRole('button', { name: viText.ui.pagination.next }))

  const alert = await screen.findByRole('alert')
  expect(within(alert).getByText(viText.ui.pagination.nextFailed)).toBeInTheDocument()
  // Still on page 1 with its records.
  expect(within(pagerOf()).getByText(`${viText.ui.pagination.page} 1`)).toBeInTheDocument()
  expect(screen.getByText(firstRow)).toBeInTheDocument()

  fireEvent.click(within(alert).getByRole('button', { name: viText.common.retry }))
  expect(await screen.findByText(secondRow)).toBeInTheDocument()
  expect(within(pagerOf()).getByText(`${viText.ui.pagination.page} 2`)).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  // Back to page 1 without another request.
  fireEvent.click(within(pagerOf()).getByRole('button', { name: viText.ui.pagination.previous }))
  expect(await screen.findByText(firstRow)).toBeInTheDocument()
}

function base(router: Parameters<Parameters<typeof createTestApp>[1]>[0], codes: string[]) {
  router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
  router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
}

describe('cursor pagination', () => {
  beforeEach(() => clearCsrfToken())

  it('keeps the users page, its search and cursor when the next page fails', async () => {
    const backend = pagedBackend()
    const searches: string[] = []
    const app = createTestApp('/admin/users?q=ann', (router) => {
      base(router, [P.usersRead])
      router.service(UserService, {
        listUsers: (req) => {
          searches.push(req.search)
          const { items, nextPageToken } = backend.page(
            req.pageToken,
            [{ id: 'u-1', username: 'ann.first', email: 'ann1@example.test', displayName: 'Ann First' }],
            [{ id: 'u-2', username: 'ann.second', email: 'ann2@example.test', displayName: 'Ann Second' }],
          )
          return { users: items, nextPageToken }
        },
      })
    })
    renderApp(app)

    await failThenRetry('Ann First', 'Ann Second')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
    expect(new Set(searches)).toEqual(new Set(['ann']))
    expect(screen.getByRole('searchbox')).toHaveValue('ann')
  })

  it('keeps the products page when the next page fails', async () => {
    const backend = pagedBackend()
    const app = createTestApp('/admin/products', (router) => {
      base(router, [P.productsRead])
      router.service(ProductService, {
        listProducts: (req) => {
          const { items, nextPageToken } = backend.page(
            req.pageToken,
            [{ id: 'p-1', slug: 'ek43', name: 'Máy xay EK43', version: 1n }],
            [{ id: 'p-2', slug: 'linea', name: 'Máy pha Linea', version: 1n }],
          )
          return { products: items, nextPageToken }
        },
      })
    })
    renderApp(app)

    await failThenRetry('Máy xay EK43', 'Máy pha Linea')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
  })

  it('keeps the audit page when the next page fails', async () => {
    const backend = pagedBackend()
    const app = createTestApp('/admin/audit', (router) => {
      base(router, [P.auditRead])
      router.service(AuditService, {
        listAuditRecords: (req) => {
          const { items, nextPageToken } = backend.page(
            req.pageToken,
            [{ id: 'a-1', action: 'identity.user.created', resourceType: 'identity.user', resourceId: 'first-resource' }],
            [{ id: 'a-2', action: 'identity.user.disabled', resourceType: 'identity.user', resourceId: 'second-resource' }],
          )
          return { records: items, nextPageToken }
        },
      })
    })
    renderApp(app)

    await failThenRetry('identity.user.created', 'identity.user.disabled')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
  })
})

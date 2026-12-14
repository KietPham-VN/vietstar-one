import { Code, ConnectError, type ConnectRouter } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { AuditService } from '@vietstar/api-client/identity/audit'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { UserService } from '@vietstar/api-client/identity/users'
import { SystemService } from '@vietstar/api-client/system'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  click,
  currentUser,
  findBy,
  hasText,
  type RenderedApp,
  renderApp,
  byText,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
} from '../testing/render-app'
import { P } from './core/identity/permissions'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// Ported from 213da57:apps/web/src/pages/admin/list-pagination.test.tsx.
// Audit defect D5: a failed next-page load must not advance the page. The
// current records, cursor and filters stay, an error with Retry appears, and
// Retry then shows the next page.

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

const pager = (app: RenderedApp) => byText(app.root, 'nav', 'Phân trang')
const pagerButton = (app: RenderedApp, name: string) => byText(pager(app), 'button', name)

async function failThenRetry(app: RenderedApp, firstRow: string, secondRow: string) {
  await findBy(app, () => {
    expect(hasText(app.root, firstRow)).toBe(true)
  })
  await click(app, pagerButton(app, 'Sau'))

  const alert = await findBy(app, () => byText(app.root, '[role="alert"]', /Không tải được trang tiếp theo/))
  // Still on page 1 with its records.
  expect(hasText(pager(app), 'Trang 1')).toBe(true)
  expect(hasText(app.root, firstRow)).toBe(true)

  await click(app, byText(alert, 'button', 'Thử lại'))
  await findBy(app, () => {
    expect(hasText(app.root, secondRow)).toBe(true)
  })
  expect(hasText(pager(app), 'Trang 2')).toBe(true)
  expect(app.root.querySelector('[role="alert"]')).toBeNull()

  // Back to page 1 without another request.
  await click(app, pagerButton(app, 'Trước'))
  await findBy(app, () => {
    expect(hasText(app.root, firstRow)).toBe(true)
  })
}

function base(router: ConnectRouter, codes: string[]) {
  router.service(AuthService, { getCurrentUser: () => currentUser(codes) })
  router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
}

describe('cursor pagination', () => {
  it('keeps the users page, its search and cursor when the next page fails', async () => {
    const backend = pagedBackend()
    const searches: string[] = []
    const app = await renderApp('/admin/users?q=ann', (router) => {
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

    await failThenRetry(app, 'Ann First', 'Ann Second')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
    expect(new Set(searches)).toEqual(new Set(['ann']))
    expect(app.root.querySelector<HTMLInputElement>('input[type="search"]')?.value).toBe('ann')
  })

  it('keeps the products page when the next page fails', async () => {
    const backend = pagedBackend()
    const app = await renderApp('/admin/products', (router) => {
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

    await failThenRetry(app, 'Máy xay EK43', 'Máy pha Linea')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
  })

  it('keeps the audit page when the next page fails', async () => {
    const backend = pagedBackend()
    const app = await renderApp('/admin/audit', (router) => {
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

    await failThenRetry(app, 'identity.user.created', 'identity.user.disabled')
    expect(backend.calls).toEqual(['', 'cursor-2', 'cursor-2'])
  })
})

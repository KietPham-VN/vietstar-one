import { ProductCategory } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Code, ConnectError } from '@connectrpc/connect'
import { beforeAll, describe, expect, it } from 'vitest'
import { byText, click, findBy, preloadApp, PRELOAD_TIMEOUT_MS, renderApp } from '../../../testing/render-app'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

describe('storefront home', () => {
  it('uses two bounded public queries and keeps accessory filtering on the server', async () => {
    const requests: { pageSize: number; category: ProductCategory }[] = []
    let contactRequests = 0
    const app = await renderApp('/', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => {
          contactRequests++
          return {}
        },
        listPublishedProducts: (request) => {
          requests.push({ pageSize: request.pageSize, category: request.category })
          return {
            products: [
              {
                id: String(request.category),
                slug: request.category === ProductCategory.ACCESSORY ? 'tamper' : 'espresso',
                name: request.category === ProductCategory.ACCESSORY ? 'Tamper' : 'Máy pha',
                category: request.category,
              },
            ],
            nextPageToken: '',
          }
        },
      }),
    )
    await findBy(app, () => {
      expect(app.root.querySelectorAll('vs-product-card')).toHaveLength(2)
    })
    expect(requests).toEqual(
      expect.arrayContaining([
        { pageSize: 4, category: ProductCategory.UNSPECIFIED },
        { pageSize: 4, category: ProductCategory.ACCESSORY },
      ]),
    )
    expect(requests).toHaveLength(2)
    expect(contactRequests).toBe(1)
    expect(app.root.querySelectorAll('h1')).toHaveLength(1)
    expect(app.root.querySelector('#home-accessories')?.closest('section')?.textContent).toContain('Tamper')
    expect(app.root.querySelector('#home-accessories')?.closest('section')?.querySelector('a')?.getAttribute('href')).toBe(
      '/products?category=accessory',
    )
    expect(app.root.querySelector('a[href="/products/tamper"]')).not.toBeNull()
    expect(app.root.querySelector('a[href^="https://zalo.me"]')).toBeNull()
  })

  it('leaves empty shelves out without inventing products or contact details', async () => {
    const app = await renderApp('/', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({}),
        listPublishedProducts: () => ({ products: [] }),
      }),
    )
    await findBy(app, () => {
      expect(app.root.querySelector('#home-title')).not.toBeNull()
      expect(app.root.querySelector('vs-product-shelf')).toBeNull()
    })
    expect(app.root.querySelector('#home-latest')).toBeNull()
    expect(app.root.querySelector('#home-accessories')).toBeNull()
    expect(app.root.querySelectorAll('vs-product-card')).toHaveLength(0)
    expect(app.root.querySelector('a[href="/contact"]')).not.toBeNull()
    expect(app.root.querySelector('footer a[href^="tel:"]')).toBeNull()
    expect(app.root.querySelector('footer a[href^="mailto:"]')).toBeNull()
  })

  it('retries a failed shelf independently', async () => {
    let firstFailed = true
    const categories: ProductCategory[] = []
    const app = await renderApp('/', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({}),
        listPublishedProducts: (request) => {
          categories.push(request.category)
          if (request.category === ProductCategory.UNSPECIFIED && firstFailed) throw new ConnectError('offline', Code.Unavailable)
          return { products: [] }
        },
      }),
    )
    const retry = await findBy(app, () => byText(app.root.querySelector('vs-product-shelf') ?? app.root, 'button', 'Thử lại'))
    firstFailed = false
    await click(app, retry)
    await findBy(app, () => {
      expect(app.root.querySelector('vs-product-shelf')).toBeNull()
    })
    expect(categories.filter((c) => c === ProductCategory.ACCESSORY)).toHaveLength(1)
  })
})

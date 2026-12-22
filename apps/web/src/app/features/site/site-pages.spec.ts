import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Router } from '@angular/router'
import { TestBed } from '@angular/core/testing'
import { beforeAll, describe, expect, it } from 'vitest'
import { byText, click, findBy, type RenderedApp, renderApp, preloadApp, PRELOAD_TIMEOUT_MS } from '../../../testing/render-app'

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

// Ported from 213da57:apps/web/src/pages/site/site-header.test.tsx and products-page.test.tsx.

async function renderSite(path = '/contact') {
  return renderApp(path, (router) => router.service(PublicCatalogService, { getSiteContact: () => ({}) }))
}

const menuButton = (app: RenderedApp) => byText(app.root, 'button', 'Menu điều hướng')
const panel = (app: RenderedApp) => {
  const found = app.root.querySelector<HTMLElement>(`#${menuButton(app).getAttribute('aria-controls') ?? ''}`)
  if (!found) throw new Error('no navigation panel')
  return found
}

describe('SiteHeader', () => {
  it('keeps every link on one line and outside any scrolling box', async () => {
    const app = await renderSite()
    const nav = await findBy(app, () => byText(app.root, 'nav', 'Điều hướng website'))
    expect(nav.closest('[class*="overflow-"]')).toBeNull()
    const links = [...nav.querySelectorAll('a')]
    expect(links).toHaveLength(3)
    for (const link of links) expect(link.classList).toContain('whitespace-nowrap')
  })

  it('opens the navigation from the menu button below 1024 px and closes it with Escape', async () => {
    const app = await renderSite()
    const button = await findBy(app, () => menuButton(app))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(panel(app).classList).toContain('hidden')
    expect(panel(app).classList).toContain('lg:block')
    expect(panel(app).querySelector('[aria-label="Giao diện"]')).toBeNull()

    await click(app, button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(panel(app).classList).not.toContain('hidden')

    button.focus()
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await app.stable()
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(button)
  })

  it('closes the menu when a link is chosen', async () => {
    const app = await renderSite()
    const button = await findBy(app, () => menuButton(app))
    await click(app, button)
    await click(app, byText(panel(app), 'a', 'Sản phẩm'))
    const heading = await findBy(app, () => byText(app.root, 'h1', 'Danh mục sản phẩm'))
    expect(heading).toBeTruthy()
    expect(menuButton(app).getAttribute('aria-expanded')).toBe('false')
  })
})

describe('site contact', () => {
  it('is loaded once for the website frame and the page inside it', async () => {
    let calls = 0
    const app = await renderApp('/contact', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => {
          calls++
          return { contact: { companyName: 'Vietstar Test', phone: '0900000000' } }
        },
      }),
    )
    await findBy(app, () => {
      expect(app.root.querySelector('footer')?.textContent).toContain('Vietstar Test')
      expect(app.root.querySelector('main')?.textContent).toContain('0900000000')
    })
    expect(calls).toBe(1)
  })
})

// Issue #1: changing a catalog filter left the previous filter bar on the
// page, so bars piled up. Exactly one filter bar must exist after any
// sequence of filter changes, and it must show the current filter.

interface Filters {
  q?: string
  category?: string
  condition?: string
}

async function catalogApp() {
  const requests: { search: string; category: ProductCategory; condition: ProductCondition }[] = []
  const app = await renderApp('/products', (router) => {
    router.service(PublicCatalogService, {
      getSiteContact: () => ({}),
      listPublishedProducts: (req) => {
        requests.push({ search: req.search, category: req.category, condition: req.condition })
        return { products: [], nextPageToken: '' }
      },
    })
  })
  return { app, requests }
}

async function filterTo(app: RenderedApp, queryParams: Filters) {
  await TestBed.inject(Router).navigate(['/products'], { queryParams })
  await app.stable()
}

async function expectOneBar(app: RenderedApp, search: string) {
  await findBy(app, () => {
    expect(app.root.querySelectorAll('main [role="search"]')).toHaveLength(1)
  })
  expect(app.root.querySelector<HTMLInputElement>('#catalog-search')?.value).toBe(search)
}

describe('public catalog filters', () => {
  it('keeps one filter bar across repeated condition changes', async () => {
    const { app, requests } = await catalogApp()
    await expectOneBar(app, '')

    for (const condition of ['new', 'refurbished', 'used', 'new'] as const) {
      await filterTo(app, { condition })
      await expectOneBar(app, '')
    }
    // Each filter loads its own list (there is no response cache).
    await findBy(app, () => {
      expect(requests.map((r) => r.condition)).toEqual([
        ProductCondition.UNSPECIFIED,
        ProductCondition.NEW,
        ProductCondition.REFURBISHED,
        ProductCondition.USED,
        ProductCondition.NEW,
      ])
    })
  })

  it('keeps one filter bar across repeated category changes', async () => {
    const { app, requests } = await catalogApp()
    await expectOneBar(app, '')

    for (const category of ['grinder', 'espresso_machine', 'water_treatment'] as const) {
      await filterTo(app, { category })
      await expectOneBar(app, '')
    }
    await findBy(app, () => {
      expect(requests.at(-1)?.category).toBe(ProductCategory.WATER_TREATMENT)
    })
  })

  it('keeps one filter bar when search, category and condition combine and are cleared', async () => {
    const { app, requests } = await catalogApp()
    await expectOneBar(app, '')

    await filterTo(app, { q: 'ek43' })
    await expectOneBar(app, 'ek43')
    await filterTo(app, { q: 'ek43', category: 'grinder' })
    await expectOneBar(app, 'ek43')
    await filterTo(app, { q: 'ek43', category: 'grinder', condition: 'used' })
    await expectOneBar(app, 'ek43')
    await findBy(app, () => {
      expect(requests.at(-1)).toEqual({ search: 'ek43', category: ProductCategory.GRINDER, condition: ProductCondition.USED })
    })

    // Clearing resets the same single bar.
    await filterTo(app, {})
    await expectOneBar(app, '')
    expect([...app.root.querySelectorAll('a')].some((link) => link.textContent.includes('Xóa bộ lọc'))).toBe(false)
  })
})

// PERF-005: the photos a visitor sees when the page opens must not wait for lazy loading.
describe('public catalog photos', () => {
  it('loads the first row at once and the rest when they come near', async () => {
    const products = Array.from({ length: 6 }, (_, index) => ({
      id: `p-${index}`,
      slug: `may-${index}`,
      name: `Máy ${index}`,
      cover: {
        thumbnailUrl: `/media/catalog/p-${index}/thumbnail`,
        displayUrl: `/media/catalog/p-${index}/display`,
        width: 640,
        height: 480,
      },
    }))
    const app = await renderApp('/products', (router) => {
      router.service(PublicCatalogService, { getSiteContact: () => ({}), listPublishedProducts: () => ({ products, nextPageToken: '' }) })
    })

    const photos = await findBy(app, () => {
      const found = [...app.root.querySelectorAll<HTMLImageElement>('vs-product-card img')]
      expect(found).toHaveLength(6)
      return found
    })
    expect(photos.map((photo) => photo.getAttribute('loading'))).toEqual(['eager', 'eager', 'eager', 'eager', 'lazy', 'lazy'])
    expect(photos.map((photo) => photo.getAttribute('fetchpriority'))).toEqual(['high', 'high', 'high', 'high', null, null])
  })
})

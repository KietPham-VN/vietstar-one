import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Router } from '@angular/router'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError } from '@connectrpc/connect'
import { beforeAll, describe, expect, it } from 'vitest'
import { formatPhone } from './contact-details'
import {
  byText,
  click,
  fieldByLabel,
  findBy,
  type RenderedApp,
  renderApp,
  preloadApp,
  PRELOAD_TIMEOUT_MS,
  type,
} from '../../../testing/render-app'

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
      expect(app.root.querySelector('main')?.textContent).toContain('0900 000 000')
    })
    expect(calls).toBe(1)
  })
})

describe('contact page', () => {
  it('shows each number once, grouped, with one action, beside one callback form', async () => {
    const app = await renderApp('/contact', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({ contact: { phone: '0900000000', zaloPhone: '0901234568', mapUrl: 'https://maps.example.test/v' } }),
        getLeadConsent: () => ({ consent: { version: 'v1', text: 'Tôi đồng ý.' } }),
      }),
    )
    const main = await findBy(app, () => {
      const found = app.root.querySelector('main')
      expect(found?.textContent).toContain('0901 234 568')
      return found ?? app.root
    })
    expect(main.querySelectorAll('a[href="https://zalo.me/0901234568"]')).toHaveLength(1)
    expect(main.querySelector('a[href="https://zalo.me/0901234568"]')?.textContent).toBe('Nhắn Zalo (mở trong thẻ mới)')
    expect(main.querySelectorAll('a[href="tel:0900000000"]')).toHaveLength(1)
    expect(main.querySelector('a[href="https://maps.example.test/v"]')).not.toBeNull()
    expect(byText(main, 'a', 'Đến biểu mẫu gọi lại').getAttribute('href')).toBe('/contact#contact-form')
    expect(main.querySelector('#contact-form form')).not.toBeNull()
    expect(main.textContent.match(/gọi lại hoặc nhắn Zalo/g)).toHaveLength(1)
  })

  it('shows the weekly hours line by line, and no heading for them without any', async () => {
    const hours = 'Thứ hai – Thứ bảy: 07:00–11:30, 13:00–22:00\nChủ nhật: Nghỉ'
    const withHours = async (businessHours: string) => {
      TestBed.resetTestingModule()
      const app = await renderApp('/contact', (router) =>
        router.service(PublicCatalogService, { getSiteContact: () => ({ contact: { phone: '0900000000', businessHours } }) }),
      )
      await findBy(app, () => {
        expect(app.root.querySelector('main')?.textContent).toContain('0900 000 000')
      })
      return app.root
    }
    const shown = await withHours(hours)
    const places = [...shown.querySelectorAll('main dd, footer *')].filter((element) => element.textContent.trim() === hours)
    expect(places.length).toBeGreaterThan(0)
    for (const place of places) expect(place.classList).toContain('whitespace-pre-line')

    expect((await withHours('')).textContent).not.toContain('Giờ làm việc')
  })

  it.each([
    ['0901234568', '0901 234 568'],
    ['+84901234568', '+84 901 234 568'],
    ['028 3822 1234', '028 3822 1234'],
    ['19001234', '19001234'],
  ])('writes %s as %s', (typed, shown) => {
    expect(formatPhone(typed)).toBe(shown)
  })
})

describe('the way back from a product', () => {
  const back = (app: RenderedApp) => byText(app.root, 'main a', 'Quay lại danh mục').getAttribute('href')
  const backend = (path: string) =>
    renderApp(path, (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({}),
        getPublishedProduct: ({ slug }) => ({ product: { id: '1', slug, name: 'Máy pha' } }),
      }),
    )

  it('leads to the catalog as the visitor left it, with its search, group and condition', async () => {
    const app = await backend('/products?q=may&category=grinder&condition=used')
    await TestBed.inject(Router).navigateByUrl('/products/aurora')
    await app.stable()
    expect(back(app)).toBe('/products?q=may&category=grinder&condition=used')
  })

  it('still leads there after the visitor went on to the contact page and came back', async () => {
    const app = await backend('/products?q=may&category=grinder')
    for (const url of ['/products/aurora', '/contact?product=aurora', '/products/aurora']) await TestBed.inject(Router).navigateByUrl(url)
    await app.stable()
    expect(back(app)).toBe('/products?q=may&category=grinder')
  })

  it.each(['/', '/products/aurora'])('leads to the plain catalog for somebody who came from %s', async (from) => {
    const app = await backend(from)
    await TestBed.inject(Router).navigateByUrl('/products/other')
    await app.stable()
    expect(back(app)).toBe('/products')
  })
})

describe('what a visitor asks about', () => {
  const NAME = 'Máy pha cà phê Aurora hai group'
  const site = (path: string, contact: object = {}) =>
    renderApp(path, (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({ contact }),
        getLeadConsent: () => ({ consent: { version: 'v1', text: 'Tôi đồng ý.' } }),
        getPublishedProduct: ({ slug }) => {
          if (slug !== 'aurora') throw new ConnectError('no product', Code.NotFound)
          return { product: { id: '1', slug, name: NAME } }
        },
      }),
    )
  const note = (app: RenderedApp) => fieldByLabel(app.root, 'Nhu cầu của bạn') as HTMLTextAreaElement

  it('goes from the product page into the contact form, where it can be changed', async () => {
    const app = await site('/products/aurora', { phone: '0900000000' })
    await click(app, await findBy(app, () => byText(app.root, 'main a', 'Liên hệ về sản phẩm này')))
    await findBy(app, () => {
      expect(note(app).value).toBe(`Tôi quan tâm: ${NAME}`)
    })
    expect(TestBed.inject(Router).url).toBe('/contact?product=aurora#contact-form')
    await type(app, note(app), '')
    expect(note(app).value).toBe('')
  })

  it('follows the address while it is untouched, and stays as the visitor left it afterwards', async () => {
    const app = await site('/contact?topic=vita-coffee')
    await findBy(app, () => {
      expect(note(app).value).toBe('Tôi quan tâm: Cà phê hạt Vita')
    })
    const shows = async (url: string, text: string) => {
      await TestBed.inject(Router).navigateByUrl(url)
      await app.stable()
      await findBy(app, () => {
        expect(note(app).value).toBe(text)
      })
    }
    await shows('/contact', '')
    await shows('/contact?topic=takeaway-cart', 'Tôi quan tâm: Xe cà phê mang đi')
    await type(app, note(app), '')
    await shows('/contact?topic=vita-coffee', '')
  })

  it('is still there after the jump to the form', async () => {
    const app = await site('/contact?topic=vita-coffee')
    await click(app, await findBy(app, () => byText(app.root, 'main a', 'Đến biểu mẫu gọi lại')))
    await app.stable()
    expect(TestBed.inject(Router).url).toBe('/contact?topic=vita-coffee#contact-form')
    expect(note(app).value).toBe('Tôi quan tâm: Cà phê hạt Vita')
  })

  it('stays usable for an address that names two products', async () => {
    const app = await site('/contact?product=aurora&product=other')
    expect((await findBy(app, () => note(app))).value).toBe('')
  })

  it('is asked for by the contact link that stands in for missing numbers too', async () => {
    const app = await site('/products/aurora')
    const link = await findBy(app, () => byText(app.root, '[data-testid="mobile-contact-bar"] a', 'Liên hệ về sản phẩm này'))
    expect(link.getAttribute('href')).toBe('/contact?product=aurora#contact-form')
  })

  it.each([
    ['?topic=takeaway-cart', 'Tôi quan tâm: Xe cà phê mang đi'],
    ['?topic=vita-coffee', 'Tôi quan tâm: Cà phê hạt Vita'],
    ['?q=ek43', 'Tôi quan tâm: ek43'],
    ['', ''],
    ['?q=%20', ''],
    [`?q=${'x'.repeat(101)}`, ''],
    ['?topic=constructor', ''],
    ['?product=%3Cb%3Eunknown%3C%2Fb%3E', ''],
  ])('opens the form for /contact%s with "%s"', async (query, text) => {
    const app = await site(`/contact${query}`)
    await findBy(app, () => {
      expect(note(app).value).toBe(text)
    })
    await app.stable()
    expect(note(app).value).toBe(text)
    expect(app.root.querySelector('main')?.textContent).not.toMatch(/unknown|constructor/)
  })

  it('keeps what the visitor typed before the product was known', async () => {
    const app = await site('/contact')
    await findBy(app, () => note(app))
    await type(app, note(app), 'Tôi cần báo giá')
    await TestBed.inject(Router).navigateByUrl('/contact?product=aurora')
    await app.stable()
    expect(note(app).value).toBe('Tôi cần báo giá')
  })

  it('offers contact, and the catalog once, where a product is not there', async () => {
    const app = await site('/products/gone', { phone: '0900000000' })
    const ask = await findBy(app, () => byText(app.root, 'main a', 'Hỏi Vietstar'))
    expect(ask.getAttribute('href')).toBe('/contact#contact-form')
    expect(app.root.querySelector('main a[href="tel:0900000000"]')).not.toBeNull()
    expect(app.root.querySelectorAll('main a[href="/products"]')).toHaveLength(1)
  })

  it('names the number in the short call button of the bar on phones', async () => {
    const app = await site('/products/aurora', { phone: '0900000000', zaloPhone: '0901234568' })
    const links = await findBy(app, () => {
      const found = [...app.root.querySelectorAll('[data-testid="mobile-contact-bar"] a')]
      expect(found).toHaveLength(2)
      return found
    })
    expect(links[0]?.textContent.trim()).toBe('Gọi 0900000000')
    expect(links[0]?.querySelector('.sr-only')?.textContent).toBe('0900000000')
  })
})

describe('public catalog states', () => {
  const catalog = (path: string, list: () => object) =>
    renderApp(path, (router) => router.service(PublicCatalogService, { getSiteContact: () => ({}), listPublishedProducts: list }))
  const main = (app: RenderedApp) => app.root.querySelector('main') ?? app.root

  it('offers consultation when nothing is published', async () => {
    const app = await catalog('/products', () => ({ products: [] }))
    const link = await findBy(app, () => byText(main(app), 'vs-empty-state a', 'Liên hệ tư vấn'))
    expect(link.getAttribute('href')).toBe('/contact')
    expect(main(app).textContent).not.toContain('Xóa bộ lọc')
  })

  it('invites a visitor who found nothing to ask Vietstar, with the words searched for', async () => {
    const app = await renderApp('/products?q=ek43&category=grinder', (router) =>
      router.service(PublicCatalogService, {
        getSiteContact: () => ({ contact: { phone: '0900000000', zaloPhone: '0901234568' } }),
        listPublishedProducts: () => ({ products: [] }),
      }),
    )
    const ask = await findBy(app, () => byText(main(app), 'vs-empty-state a', 'Hỏi Vietstar'))
    expect(ask.getAttribute('href')).toBe('/contact?q=ek43#contact-form')
    await findBy(app, () => {
      expect(main(app).querySelector('vs-empty-state a[href="tel:0900000000"]')).not.toBeNull()
    })
    expect(main(app).querySelector('vs-empty-state a[href="https://zalo.me/0901234568"]')).not.toBeNull()
    expect(main(app).textContent).toContain('Không có sản phẩm phù hợp')
    // Clearing the filters is offered once, in the filter bar.
    const clear = [...main(app).querySelectorAll('a')].filter((link) => link.textContent.includes('Xóa bộ lọc'))
    expect(clear.map((link) => link.getAttribute('href'))).toEqual(['/products'])
  })

  it.each([
    ['', '1 sản phẩm'],
    ['next', '1+ sản phẩm'],
  ])('counts the products shown (next page: "%s")', async (nextPageToken, text) => {
    const app = await catalog('/products', () => ({ products: [{ id: '1', slug: 'may-1', name: 'Máy 1' }], nextPageToken }))
    await findBy(app, () => byText(main(app), 'p', text))
  })

  it('offers a retry when the catalog cannot be read', async () => {
    let failing = true
    const app = await catalog('/products', () => {
      if (failing) throw new ConnectError('denied', Code.Internal)
      return { products: [] }
    })
    const retry = await findBy(app, () => byText(main(app), 'button', 'Thử lại'))
    expect(main(app).querySelector('vs-empty-state')).toBeNull()
    failing = false
    await click(app, retry)
    await findBy(app, () => byText(main(app), 'vs-empty-state a', 'Liên hệ tư vấn'))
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

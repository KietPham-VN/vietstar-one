import { ApplicationRef } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Router } from '@angular/router'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { Code, ConnectError } from '@connectrpc/connect'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AnalyticsConsent } from './analytics-consent'
import { byText, click, findBy, preloadApp, PRELOAD_TIMEOUT_MS, type RenderedApp, renderApp } from '../../../testing/render-app'

const ID = 'G-TEST123456'
const PHONE = '0912345678'
const page = window as unknown as Record<string, unknown> & { dataLayer?: ArrayLike<unknown>[] }

beforeAll(preloadApp, PRELOAD_TIMEOUT_MS)

beforeEach(() => {
  localStorage.clear()
  const tag = document.createElement('meta')
  tag.name = 'vietstar-analytics'
  tag.content = ID
  document.head.append(tag)
})

afterEach(() => {
  for (const element of document.querySelectorAll('meta[name="vietstar-analytics"], script[src*="googletagmanager"], vs-consent-banner'))
    element.remove()
  delete page.dataLayer
  Reflect.deleteProperty(page, `ga-disable-${ID}`)
  document.cookie = '_ga=; path=/; max-age=0'
  localStorage.clear()
  vi.restoreAllMocks()
})

const product = { id: 'p-1', slug: 'may-pha-thu', name: 'Máy pha thử', brand: 'Thử' }

const open = (path: string, ready: () => Promise<void> = () => Promise.resolve()) =>
  renderApp(path, (router) =>
    router.service(PublicCatalogService, {
      getSiteContact: () => ({ contact: { siteName: 'Vietstar Test', phone: '0900000001' } }),
      getLeadConsent: () => ({ consent: { version: 'v1', text: 'Tôi đồng ý.' } }),
      listPublishedProducts: () => ({ products: [product], nextPageToken: '' }),
      getPublishedProduct: async ({ slug }) => {
        await ready()
        if (slug !== product.slug) throw new ConnectError('not found', Code.NotFound)
        return { product }
      },
    }),
  )

const banner = () => document.querySelector<HTMLElement>('vs-consent-banner section')
const script = () => document.querySelector<HTMLScriptElement>('script[src*="googletagmanager"]')
const commands = () => (page.dataLayer ?? []).map((entry) => Array.from(entry))
const events = () => commands().flatMap(([name, event, parameters]) => (name === 'event' ? [[event, parameters]] : []))
const views = () => events().filter(([event]) => event === 'page_view').length
const lastPage = () => commands().findLast(([name]) => name === 'set')?.[1]

async function answer(app: RenderedApp, label: string): Promise<void> {
  await findBy(app, () => byText(document, 'vs-consent-banner button', label))
  await click(app, byText(document, 'vs-consent-banner button', label))
  TestBed.inject(ApplicationRef).tick()
}

async function go(app: RenderedApp, url: string): Promise<void> {
  await TestBed.inject(Router).navigateByUrl(url)
  await app.stable()
}

describe('website analytics', () => {
  it('asks nothing and loads nothing where the environment has no measurement id', async () => {
    document.querySelector('meta[name="vietstar-analytics"]')?.remove()
    const app = await open('/')
    await app.stable()
    expect(banner()).toBeNull()
    expect(script()).toBeNull()
    expect(byText(app.root, 'a', 'Xem thông tin liên hệ')).toBeTruthy()
    expect(app.root.querySelector('a[href="/privacy"]')).toBeNull()
    await go(app, '/privacy')
    expect(app.root.textContent).toContain('Không tìm thấy trang.')
  })

  it('requests nothing from Google before an answer, nor after a refusal, which is kept', async () => {
    const app = await open('/')
    await vi.waitFor(async () => {
      await app.stable()
      expect(banner()).not.toBeNull()
    })
    expect(script()).toBeNull()
    await answer(app, 'Từ chối')
    expect(banner()).toBeNull()
    await go(app, '/products')
    expect(script()).toBeNull()
    expect(commands()).toEqual([])
    expect(localStorage.getItem('vietstar-analytics')).toBe('denied')
  })

  it('gives consent before the script is configured, with advertising denied', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    expect(script()?.src).toBe(`https://www.googletagmanager.com/gtag/js?id=${ID}`)
    const order = commands().map(([name, second]) => (name === 'consent' ? `consent ${String(second)}` : name))
    expect(order.slice(0, 4)).toEqual(['consent default', 'consent update', 'js', 'config'])
    expect(commands()[0]?.[2]).toEqual({
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      analytics_storage: 'denied',
    })
    expect(commands()[3]?.[2]).toMatchObject({ send_page_view: false, allow_google_signals: false })
    expect(page[`ga-disable-${ID}`]).toBe(false)
  })

  it('tells each page once with its own title, and the product that was viewed', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    expect(views()).toBe(1)
    await go(app, '/products/may-pha-thu')
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(2)
    })
    expect(lastPage()).toEqual({
      page_location: `${location.origin}/products/may-pha-thu`,
      page_referrer: `${location.origin}/`,
      page_title: 'Máy pha thử – Thử | Vietstar',
    })
    expect(events().at(-1)).toEqual(['view_item', { items: [{ item_id: 'may-pha-thu' }] }])
    await go(app, '/')
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(3)
    })
  })

  it('tells that somebody searched or filtered, never what they typed', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await go(app, `/products?q=${PHONE}`)
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(2)
    })
    await go(app, `/products?q=${PHONE}&category=grinder`)
    await go(app, `/products?q=${PHONE}&category=${PHONE}`)
    expect(events().slice(2)).toEqual([
      ['catalog_search', {}],
      ['catalog_filter', { filter: 'category', value: 'grinder' }],
    ])
    expect(JSON.stringify(commands())).not.toContain(PHONE)
  })

  it('keeps the campaign of the first page when it is a plain word', async () => {
    const app = await open(`/?utm_source=facebook&utm_campaign=${PHONE}&utm_term=x&gclid=y`)
    await answer(app, 'Đồng ý')
    expect(lastPage()).toMatchObject({ page_location: `${location.origin}/?utm_source=facebook` })
    await go(app, '/products?utm_source=facebook')
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(2)
    })
    expect(lastPage()).toMatchObject({ page_location: `${location.origin}/products` })
  })

  it('does not repeat the address of a product that does not exist', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await go(app, `/products/${PHONE}`)
    await vi.waitFor(async () => {
      await app.stable()
      expect(app.root.textContent).toContain('Không tìm thấy sản phẩm')
    })
    expect(views()).toBe(1)
    expect(JSON.stringify(commands())).not.toContain(PHONE)
  })

  it('counts a press on a way to contact the shop, and keeps the contact page silent', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await click(app, byText(app.root, 'footer a', 'Xem thông tin liên hệ'))
    expect(events().at(-1)).toEqual(['contact_action', { method: 'contact_page' }])
    await vi.waitFor(async () => {
      await app.stable()
      expect(TestBed.inject(Router).url).toBe('/contact')
    })
    const told = commands().length
    expect(page[`ga-disable-${ID}`]).toBe(true)
    app.root.querySelector<HTMLElement>('a[href^="tel:"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(commands()).toHaveLength(told)
  })

  it('stops, removes the cookies, and measures again only after a new yes', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await go(app, '/privacy')
    document.cookie = '_ga=GA1.1.1.1; path=/'
    await click(app, byText(app.root, 'button', 'Từ chối'))
    expect(document.cookie).not.toContain('_ga')
    expect(commands().at(-1)).toEqual(['consent', 'update', { analytics_storage: 'denied' }])
    expect(app.root.querySelector('[role="status"]')?.textContent).toContain('Bạn đã từ chối')
    const told = commands().length
    await go(app, '/')
    expect(commands()).toHaveLength(told)
    expect(page[`ga-disable-${ID}`]).toBe(true)

    await go(app, '/privacy')
    await click(app, byText(app.root, 'button', 'Đồng ý'))
    await go(app, '/')
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(2)
    })
    expect(commands()[told]).toEqual(['consent', 'update', { analytics_storage: 'granted' }])
    expect(page[`ga-disable-${ID}`]).toBe(false)
    expect(document.querySelectorAll('script[src*="googletagmanager"]')).toHaveLength(1)
  })

  it('stops in every open tab when another one is told to', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    localStorage.setItem('vietstar-analytics', 'denied')
    window.dispatchEvent(new StorageEvent('storage', { key: 'vietstar-analytics', newValue: 'denied' }))
    await app.stable()
    expect(page[`ga-disable-${ID}`]).toBe(true)
    const told = commands().length
    await go(app, '/products')
    expect(commands()).toHaveLength(told)
  })

  it('follows an answer that another tab removes and gives again, without telling the page twice', async () => {
    const elsewhere = async (choice?: string) => {
      if (choice) localStorage.setItem('vietstar-analytics', choice)
      else localStorage.removeItem('vietstar-analytics')
      window.dispatchEvent(new StorageEvent('storage', { key: 'vietstar-analytics', newValue: choice ?? null }))
      await app.stable()
    }
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await vi.waitFor(() => {
      expect(views()).toBe(1)
    })
    document.cookie = '_ga=GA1.1.1.1; path=/'
    await elsewhere()
    expect(page[`ga-disable-${ID}`]).toBe(true)
    expect(commands().at(-1)).toEqual(['consent', 'update', { analytics_storage: 'denied' }])
    expect(document.cookie).not.toContain('_ga')

    await elsewhere('granted')
    expect(page[`ga-disable-${ID}`]).toBe(false)
    expect(commands().at(-1)).toEqual(['consent', 'update', { analytics_storage: 'granted' }])
    expect(views()).toBe(1)
  })

  it('measures on when leaving a page is given up', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await app.stable()
    const router = TestBed.inject(Router)
    const left = router.navigateByUrl('/contact')
    expect(page[`ga-disable-${ID}`]).toBe(true)
    router.currentNavigation()?.abort()
    await left
    expect(router.url).toBe('/')
    expect(page[`ga-disable-${ID}`]).toBe(false)
  })

  it('stays silent on the contact page when the answer comes on the way there', async () => {
    const app = await open('/')
    await answer(app, 'Đồng ý')
    await app.stable()
    const consent = TestBed.inject(AnalyticsConsent)
    consent.choose('denied')
    TestBed.tick()
    const left = TestBed.inject(Router).navigateByUrl('/contact')
    consent.choose('granted')
    TestBed.tick()
    expect(page[`ga-disable-${ID}`]).toBe(true)
    await left
    await app.stable()
    expect(page[`ga-disable-${ID}`]).toBe(true)
  })

  it.each([
    ['/products;x=0912345678', '/products'],
    ['/products/may-pha-thu;x=0912345678', '/products/may-pha-thu'],
  ])('tells %s by the address of its page', async (address, path) => {
    const app = await open(address)
    await answer(app, 'Đồng ý')
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(1)
    })
    expect(lastPage()).toMatchObject({ page_location: `${location.origin}${path}` })
    expect(JSON.stringify(commands())).not.toContain(PHONE)
  })

  it('waits for the product when the answer comes before it', async () => {
    let show: () => void = () => undefined
    const shown = new Promise<void>((resolve) => (show = resolve))
    const app = await open('/', () => shown)
    void TestBed.inject(Router).navigateByUrl('/products/may-pha-thu')
    await vi.waitFor(() => {
      expect(TestBed.inject(Router).url).toBe('/products/may-pha-thu')
    })
    await vi.waitFor(() => byText(document, 'vs-consent-banner button', 'Đồng ý'))
    byText(document, 'vs-consent-banner button', 'Đồng ý').click()
    TestBed.inject(ApplicationRef).tick()
    expect(views()).toBe(0)
    show()
    await vi.waitFor(async () => {
      await app.stable()
      expect(views()).toBe(1)
    })
    expect(lastPage()).toMatchObject({ page_title: 'Máy pha thử – Thử | Vietstar' })
  })

  it.each([PHONE, '0912.345.678', '0912-345-678', 'a b', 'x'.repeat(61)])('drops the campaign value %s', async (value) => {
    const app = await open(`/?utm_source=facebook&utm_campaign=${encodeURIComponent(value)}`)
    await answer(app, 'Đồng ý')
    expect(lastPage()).toMatchObject({ page_location: `${location.origin}/?utm_source=facebook` })
  })

  it('still asks and works when the browser keeps nothing', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked')
    })
    const app = await open('/')
    await answer(app, 'Từ chối')
    expect(banner()).toBeNull()
    expect(script()).toBeNull()
  })
})

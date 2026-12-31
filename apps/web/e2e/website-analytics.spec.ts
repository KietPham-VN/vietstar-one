import { expect, type Page, test } from '@playwright/test'
import { contentSecurityPolicy } from '../src/csp'
import { expectAccessible } from './a11y'

// Google Analytics on the built website, with nothing of Google reached. The stack behind these tests has it switched
// off, as every stack has by default, so the renderer's tag and policy (src/server.ts) are put into the page on its way,
// and a small script stands in for Google's: it sends every event to Google's address and sets its cookie, unless the
// switch for the measurement id is on.

const ID = 'G-TEST123456'
const PHONE = '0912345678'

function standIn(id: string): void {
  const queue = (window as unknown as { dataLayer: unknown[] }).dataLayer
  let page: Record<string, string> = {}
  const read = (entry: unknown) => {
    const [command, name, parameters] = Array.from(entry as ArrayLike<unknown>) as [string, string, Record<string, string>]
    if (command === 'set') page = name as unknown as Record<string, string>
    if (command !== 'event' || (window as unknown as Record<string, unknown>)[`ga-disable-${id}`]) return
    document.cookie = '_ga=GA1.1.1.1; path=/'
    void fetch('https://region1.google-analytics.com/g/collect', {
      method: 'POST',
      mode: 'no-cors',
      body: JSON.stringify({ name, ...page, ...parameters }),
    }).catch(() => undefined)
  }
  queue.forEach(read)
  queue.push = (...entries) => {
    entries.forEach(read)
    return queue.length
  }
}

interface Google {
  scripts: number
  events: { name?: string; page_location?: string; page_title?: string }[]
  /** Everything Google was asked for, as text. */
  sent: string[]
  violations: string[]
}

async function withAnalytics(page: Page): Promise<Google> {
  const google: Google = { scripts: 0, events: [], sent: [], violations: [] }
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) google.violations.push(message.text())
  })
  await page.route(/^https:\/\/([\w-]+\.)*(google|googletagmanager|google-analytics|doubleclick)\./, async (route) => {
    const request = route.request()
    google.sent.push(`${request.url()} ${request.postData() ?? ''} ${JSON.stringify(request.headers())}`)
    if (request.url().includes('/gtag/js')) {
      google.scripts++
      return route.fulfill({ contentType: 'text/javascript', body: `(${standIn.toString()})(${JSON.stringify(ID)})` })
    }
    google.events.push(JSON.parse(request.postData() ?? '{}') as Google['events'][number])
    return route.fulfill({ status: 204 })
  })
  await page.route(
    (url) => /^\/(products.*|contact)?$/.test(url.pathname),
    async (route) => {
      if (route.request().resourceType() !== 'document') return route.fallback()
      const response = await route.fetch()
      const body = (await response.text()).replace('</head>', `<meta name="vietstar-analytics" content="${ID}"></head>`)
      const headers = { ...response.headers(), 'content-security-policy': contentSecurityPolicy(body, true) }
      return route.fulfill({ response, body, headers })
    },
  )
  return google
}

const question = (page: Page) => page.getByRole('region', { name: /Google Analytics/ })
const names = (google: Google) => google.events.map((event) => event.name)
const viewed = (google: Google) =>
  google.events.filter((event) => event.name === 'page_view').map((event) => new URL(String(event.page_location)).pathname)
const analyticsCookies = async (page: Page) => (await page.context().cookies()).filter((cookie) => cookie.name.startsWith('_ga'))

test.describe('website analytics', { tag: '@website' }, () => {
  test('without an answer and after a refusal Google is never asked for anything', async ({ page }) => {
    const google = await withAnalytics(page)
    await page.goto('/')
    await expect(question(page)).toBeVisible()
    await page.waitForLoadState('networkidle')
    await question(page).getByRole('button', { name: 'Từ chối' }).click()
    await expect(question(page)).toHaveCount(0)
    await page.reload()
    await page.waitForLoadState('networkidle')
    await expect(question(page)).toHaveCount(0)
    expect(google.sent).toEqual([])
    expect(await analyticsCookies(page)).toEqual([])
  })

  test('each page is told once, Back included, under the policy of the page', async ({ page }) => {
    const google = await withAnalytics(page)
    await page.goto('/')
    await question(page).getByRole('button', { name: 'Đồng ý' }).click()
    await expect.poll(() => viewed(google)).toEqual(['/'])
    await page.getByRole('link', { name: 'Sản phẩm', exact: true }).first().click()
    await expect.poll(() => viewed(google)).toEqual(['/', '/products'])
    await page.goBack()
    await expect.poll(() => viewed(google)).toEqual(['/', '/products', '/'])
    await page.waitForLoadState('networkidle')
    expect(viewed(google)).toHaveLength(3)
    expect(google.scripts).toBe(1)
    expect(google.events[1]?.page_title).toContain('Danh mục sản phẩm')
    expect(google.violations).toEqual([])
  })

  test('a phone number typed into the search reaches Google in no form', async ({ page }) => {
    const google = await withAnalytics(page)
    await page.goto(`/products?q=${PHONE}&token=synthetic`)
    await question(page).getByRole('button', { name: 'Đồng ý' }).click()
    await expect.poll(() => names(google)).toEqual(['page_view', 'catalog_search'])
    await page.getByRole('searchbox').first().fill(`${PHONE}9`)
    await page.getByRole('searchbox').first().press('Enter')
    await expect.poll(() => names(google)).toEqual(['page_view', 'catalog_search', 'catalog_search'])
    for (const secret of [PHONE, 'synthetic', 'token']) expect(google.sent.join('\n')).not.toContain(secret)
  })

  test('nothing of the contact, sign-in and staff pages is told once the script is loaded', async ({ page }) => {
    const google = await withAnalytics(page)
    await page.goto('/')
    await question(page).getByRole('button', { name: 'Đồng ý' }).click()
    await expect.poll(() => names(google)).toEqual(['page_view'])
    await page.getByRole('link', { name: 'Liên hệ', exact: true }).first().click()
    await expect(page).toHaveURL(/\/contact$/)
    await expect.poll(() => names(google)).toEqual(['page_view', 'contact_action'])
    // The staff pages are reached without leaving the document, as from a link inside the application.
    await page.evaluate(() => {
      history.pushState({}, '', '/dashboard')
      dispatchEvent(new PopStateEvent('popstate', { state: {} }))
      document.body.click()
    })
    await page.waitForLoadState('networkidle')
    const signIn = await page.goto('/login', { waitUntil: 'commit' })
    expect((await signIn?.headerValue('content-security-policy')) ?? '').not.toContain('google')
    expect(names(google)).toEqual(['page_view', 'contact_action'])
    expect(google.sent.join('\n')).not.toMatch(/dashboard|login/)
  })

  for (const width of [320, 390, 1280]) {
    test(`the question is answered with the keyboard and hides nothing at ${String(width)} px`, async ({ page }) => {
      const google = await withAnalytics(page)
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/products')
      await expect(question(page)).toBeVisible()
      await expectAccessible(page, `website-analytics-question-${String(width)}`)
      // The end of the page scrolls clear of the question.
      await page.evaluate(() => {
        scrollTo(0, document.documentElement.scrollHeight)
      })
      const [footer, box] = await Promise.all([page.locator('footer').boundingBox(), question(page).boundingBox()])
      expect((footer?.y ?? 0) + (footer?.height ?? 0)).toBeLessThanOrEqual((box?.y ?? 0) + 1)
      await page.keyboard.press('Tab')
      await expect(question(page).getByRole('link', { name: 'Thông tin về quyền riêng tư' })).toBeFocused()
      await page.keyboard.press('Tab')
      await expect(question(page).getByRole('button', { name: 'Từ chối' })).toBeFocused()
      await page.keyboard.press('Tab')
      await page.keyboard.press('Enter')
      await expect(question(page)).toHaveCount(0)
      await expect.poll(() => viewed(google)).toEqual(['/products'])
    })
  }

  test('the privacy page tells what is sent, and a change of mind stops it and removes the cookie', async ({ page }) => {
    const google = await withAnalytics(page)
    await page.goto('/')
    await question(page).getByRole('button', { name: 'Đồng ý' }).click()
    await expect.poll(async () => (await analyticsCookies(page)).length).toBe(1)
    await page.getByRole('link', { name: 'Quyền riêng tư' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Quyền riêng tư' })).toBeVisible()
    await expect(page.getByRole('status')).toHaveText('Bạn đang cho phép Google Analytics.')
    await expectAccessible(page, 'website-privacy')
    await page.getByRole('button', { name: 'Từ chối' }).click()
    await expect(page.getByRole('status')).toHaveText('Bạn đã từ chối Google Analytics.')
    expect(await analyticsCookies(page)).toEqual([])
    const before = google.sent.length
    await page.getByRole('link', { name: 'Sản phẩm', exact: true }).first().click()
    await expect(page.getByRole('heading', { level: 1, name: 'Danh mục sản phẩm' })).toBeVisible()
    await page.waitForLoadState('networkidle')
    expect(google.sent).toHaveLength(before)
  })
})

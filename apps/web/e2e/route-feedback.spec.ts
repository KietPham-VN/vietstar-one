import type { Locator, Page, Request, Route } from '@playwright/test'
import { expect, test } from './support'
import { unfold } from './side-menu'

// Moving between pages (DESIGN.md "Moving between pages"): the click is acknowledged at once, the frame stays, only the
// content changes, and the feedback ends with the navigation however that ends. Slow code is held by the test and let
// through explicitly, so nothing here depends on timing.

const SCRIPTS = /\/chunk-[\w-]+\.js$/

const line = (page: Page) => page.getByTestId('route-pending')
const announced = (page: Page) => page.getByTestId('route-announcement')
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name })
const siteNav = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng website' })
const staffNav = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng chính' })

/** Holds every script asked for from now on until `release`. */
async function holdCode(page: Page) {
  const held: Route[] = []
  let released = false
  await page.route(SCRIPTS, async (route) => {
    if (released) await route.continue()
    else held.push(route)
  })
  return {
    /** The destination's code was asked for and is held. */
    asked: () => expect.poll(() => held.length).toBeGreaterThan(0),
    release: async () => {
      released = true
      await Promise.all(held.map((route) => route.continue()))
    },
  }
}

/** The page is opening `destination`: it is marked, and `current` is still the page shown. */
async function expectPending(page: Page, destination: Locator, current: Locator) {
  await expect(line(page)).toBeAttached()
  await expect(destination).toHaveAttribute('data-pending')
  await expect(destination).not.toHaveAttribute('aria-current')
  await expect(current).toHaveAttribute('aria-current', 'page')
  await expect(announced(page)).toHaveText('Đang mở trang…')
}

async function expectAtRest(page: Page) {
  await expect(line(page)).toHaveCount(0)
  await expect(page.locator('a[data-pending]')).toHaveCount(0)
}

/** Records, from the first byte, every page faded in and every time the line showed. */
async function recordFeedback(page: Page) {
  await page.addInitScript(() => {
    const seen = { reveals: 0, lines: 0 }
    ;(window as unknown as { feedback: typeof seen }).feedback = seen
    document.addEventListener('animationstart', (event) => {
      if (event.target instanceof Element && event.target.matches('.vs-route-reveal')) seen.reveals++
    })
    new MutationObserver((records) => {
      for (const node of records.flatMap((record) => [...record.addedNodes])) {
        if (node instanceof Element && node.matches('.vs-route-line')) seen.lines++
      }
    }).observe(document, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { feedback: { reveals: number; lines: number } }).feedback)
}

/** Opens `path` once the application has taken over the server's document. */
async function openWebsite(page: Page, path: string) {
  await page.goto(path)
  await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
}

/** The API calls made while `act` runs and the page settles, each as its address and body. */
async function callsDuring(page: Page, act: () => Promise<void>): Promise<string[]> {
  const calls: string[] = []
  const record = (request: Request) => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/vietstar.')) calls.push(`${pathname} ${request.postDataBuffer()?.toString('base64') ?? ''}`)
  }
  page.on('request', record)
  await act()
  await page.waitForLoadState('networkidle')
  page.off('request', record)
  return calls
}

test.describe('website', { tag: '@website' }, () => {
  test('a slow page is acknowledged at once and the last click wins', async ({ page }) => {
    await openWebsite(page, '/')
    const [home, products, contact] = ['Trang chủ', 'Sản phẩm', 'Liên hệ'].map((name) =>
      siteNav(page).getByRole('link', { name, exact: true }),
    ) as [Locator, Locator, Locator]
    const title = await page.title()
    const code = await holdCode(page)

    await products.focus()
    await products.press('Enter')
    await code.asked()
    await expectPending(page, products, home)
    await expect(page).toHaveTitle(title)
    // The line lies over the frame without taking its clicks.
    expect(await page.evaluate(() => document.elementFromPoint(20, 1)?.closest('.vs-route-line') ?? null)).toBeNull()

    await contact.click()
    await expectPending(page, contact, home)
    await expect(products).not.toHaveAttribute('data-pending')
    await code.release()
    await expect(page).toHaveURL(/\/contact$/)
    await expect(contact).toHaveAttribute('aria-current', 'page')
    await expect(page).toHaveTitle(/^Liên hệ \|/)
    await expect(announced(page)).toHaveText(/^Liên hệ \|/)
    await expectAtRest(page)
    await expect(contact, 'the frame keeps the focus').toBeFocused()
  })

  test('choosing the page already shown, and Back, end the wait', async ({ page }) => {
    await openWebsite(page, '/contact')
    const nav = siteNav(page)
    await nav.getByRole('link', { name: 'Trang chủ' }).click()
    await expect(page).toHaveURL(/\/$/)
    const code = await holdCode(page)
    const products = nav.getByRole('link', { name: 'Sản phẩm' })

    await products.click()
    await code.asked()
    await expect(line(page)).toBeAttached()
    await nav.getByRole('link', { name: 'Trang chủ' }).click()
    await expectAtRest(page)

    await products.click()
    await expect(line(page)).toBeAttached()
    await page.goBack()
    await expect(page).toHaveURL(/\/contact$/)
    await expectAtRest(page)
    // The abandoned page's code arrives late and changes nothing.
    await code.release()
    await page.waitForLoadState('networkidle')
    await expect(page).toHaveURL(/\/contact$/)
    await expect(page).toHaveTitle(/^Liên hệ \|/)
    await expectAtRest(page)
  })

  test('only a new page fades in: not the first one, a filter or a jump on the page', async ({ page }) => {
    const feedback = await recordFeedback(page)
    await openWebsite(page, '/products')
    await page.getByLabel('Nhóm sản phẩm', { exact: true }).selectOption({ index: 1 })
    await expect(page).toHaveURL(/category=/)
    await page.waitForLoadState('networkidle')
    expect(await feedback()).toEqual({ reveals: 0, lines: 0 })
    await expect(announced(page)).toHaveText('')

    await siteNav(page).getByRole('link', { name: 'Liên hệ' }).click()
    await expect(page).toHaveURL(/\/contact$/)
    await expect.poll(async () => (await feedback()).reveals).toBe(1)
    const before = await feedback()
    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('a[href$="#contact-form"]').click()
    await expect(page).toHaveURL(/#contact-form$/)
    expect(await feedback()).toEqual(before)
  })

  test('with reduced motion pages change without animation and the wait still shows', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const feedback = await recordFeedback(page)
    await openWebsite(page, '/')
    const code = await holdCode(page)
    await siteNav(page).getByRole('link', { name: 'Sản phẩm' }).click()
    await code.asked()
    await expect(line(page)).toBeVisible()
    expect(await line(page).evaluate((element) => getComputedStyle(element).animationName)).toBe('none')
    await code.release()
    await expect(page).toHaveURL(/\/products$/)
    await expect(page.locator('.vs-route-reveal')).toBeVisible()
    expect((await feedback()).reveals).toBe(0)
  })

  test('code that fails to load leaves no feedback behind', async ({ page }) => {
    await openWebsite(page, '/')
    let failed = 0
    // Once: the application then loads the address afresh (core/routing/chunk-reload.ts).
    await page.route(
      SCRIPTS,
      (route) => {
        failed++
        return route.abort()
      },
      { times: 1 },
    )
    await siteNav(page).getByRole('link', { name: 'Sản phẩm' }).click()
    await expect(page).toHaveURL(/\/products$/)
    await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
    await expect(heading(page, /.+/)).toBeVisible()
    expect(failed).toBe(1)
    await expectAtRest(page)
  })

  test('focus follows a link that leaves with its page, and Back restores the scroll position', async ({ page }) => {
    await openWebsite(page, '/')
    const link = page.locator('#main a.line-card').first()
    await link.scrollIntoViewIfNeeded()
    await link.focus()
    const scrolled = await page.evaluate(() => window.scrollY)
    expect(scrolled).toBeGreaterThan(0)
    await link.press('Enter')
    await expect(page).toHaveURL(/\/products/)
    await expect(page.locator('#main')).toBeFocused()
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
    await expect.poll(async () => Math.abs((await page.evaluate(() => window.scrollY)) - scrolled)).toBeLessThan(5)
  })
})

test('staff list, report and stock: delayed, then cached, then Back', async ({ adminPage: page }) => {
  const nav = staffNav(page)
  await unfold(nav)
  const users = nav.getByRole('link', { name: 'Người dùng' })
  const figures = nav.getByRole('link', { name: 'Doanh thu trong ngày' })
  const stock = nav.getByRole('link', { name: 'Tồn kho' })
  await users.click()
  await expect(heading(page, 'Người dùng')).toBeVisible()
  await page.waitForLoadState('networkidle')
  // The same elements through every page: the frame is kept, not drawn again.
  const frame = await page.locator('aside, header').evaluateAll((elements) => {
    for (const element of elements) (element as HTMLElement).dataset.kept = ''
    return elements.length
  })

  // The report's code is not loaded yet: the list stays, and says nothing of the report.
  const code = await holdCode(page)
  const report = await callsDuring(page, async () => {
    await figures.press('Enter')
    await code.asked()
    await expectPending(page, figures, users)
    await expect(heading(page, 'Người dùng')).toBeVisible()
    await expect(page).toHaveTitle('Người dùng | Vietstar One')
    await code.release()
    await expect(heading(page, 'Doanh thu trong ngày')).toBeVisible()
    await expectAtRest(page)
  })
  await expect(figures).toBeFocused()
  await expect(figures).toHaveAttribute('aria-current', 'page')
  await expect(announced(page)).toHaveText('Doanh thu trong ngày | Vietstar One')
  expect(report.join('\n')).toContain('ListBranches')
  expect(report.length, 'no call is sent twice').toBe(new Set(report).size)
  expect(report.join('\n')).not.toContain('GetCurrentUser')

  // Its code is loaded now, and the stock page shares it.
  const stocked = await callsDuring(page, async () => {
    await stock.click()
    await expect(heading(page, 'Tồn kho')).toBeVisible()
  })
  await expectAtRest(page)
  await expect(announced(page)).toHaveText('Tồn kho | Vietstar One')
  expect(stocked.length, 'no call is sent twice').toBe(new Set(stocked).size)
  expect(stocked.join('\n')).not.toContain('GetCurrentUser')

  // Back twice without waiting ends on the list.
  await page.evaluate(() => {
    history.back()
    history.back()
  })
  await expect(heading(page, 'Người dùng')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/users$/)
  await expect(page).toHaveTitle('Người dùng | Vietstar One')
  await expect(users).toHaveAttribute('aria-current', 'page')
  await expectAtRest(page)
  await expect(page.locator('[data-kept]')).toHaveCount(frame)
})

test('of three quick clicks only the last page opens', async ({ adminPage: page }) => {
  const nav = staffNav(page)
  await unfold(nav)
  const code = await holdCode(page)
  await nav.getByRole('link', { name: 'Người dùng' }).click()
  await code.asked()
  await nav.getByRole('link', { name: 'Doanh thu trong ngày' }).click()
  const last = nav.getByRole('link', { name: 'Tồn kho' })
  await last.click()
  await expectPending(page, last, nav.getByRole('link', { name: 'Tổng quan' }))
  await expect(page.locator('a[data-pending]')).toHaveCount(1)
  await code.release()
  await expect(heading(page, 'Tồn kho')).toBeVisible()
  await expect(page).toHaveTitle('Tồn kho | Vietstar One')
  await expectAtRest(page)
  await page.goBack()
  await expect(heading(page, 'Tổng quan')).toBeVisible()
  await expectAtRest(page)
})

test('the POS takes input as soon as it opens, and input there is not a page change', async ({ adminPage: page }) => {
  const code = `R${Math.random().toString(36).slice(2, 7).toUpperCase()}`
  const feedback = await recordFeedback(page)
  // Every fade is stopped at its start: the counter works underneath it, so nothing waits for its end.
  await page.addInitScript(() => {
    document.addEventListener('animationstart', (event) => {
      if (!(event.target instanceof Element) || !event.target.matches('.vs-route-reveal')) return
      for (const animation of event.target.getAnimations()) animation.pause()
    })
  })
  await page.goto('/operations/branches/new')
  await page.getByLabel('Mã chi nhánh').fill(code)
  await page.getByLabel('Tên chi nhánh').fill(`Chi nhánh ${code}`)
  await page.getByLabel('Địa chỉ').fill('1 Lê Lợi, Quận 1, TP. Hồ Chí Minh')
  await page.getByRole('button', { name: 'Tạo chi nhánh' }).click()

  await page.getByRole('link', { name: 'Mở POS của chi nhánh' }).click()
  const cash = page.getByLabel('Tiền đầu ca (VND)')
  await page.getByRole('button', { name: '5 vào tiền đầu ca' }).click()
  await expect(cash).toHaveValue('5')
  const opened = await feedback()
  expect(opened.reveals).toBeGreaterThan(0)
  await page.getByRole('button', { name: '000 vào tiền đầu ca' }).click()
  await page.getByRole('button', { name: '0 vào tiền đầu ca', exact: true }).click()
  await expect(cash).toHaveValue('50.000')
  expect(await feedback(), 'keys on the pad animate no page').toEqual(opened)

  const bar = page.getByRole('navigation', { name: 'Chế độ quầy' })
  await bar.getByRole('link', { name: 'Pha chế' }).click()
  await expect(bar.getByRole('link', { name: 'Pha chế' })).toHaveAttribute('aria-current', 'page')
  await expectAtRest(page)
  await page.getByRole('link', { name: 'Thoát POS' }).click()
  await expect(heading(page, 'Tổng quan')).toBeVisible()
  await expectAtRest(page)
})

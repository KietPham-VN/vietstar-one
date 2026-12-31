import { expect, type Page, test } from '@playwright/test'
import { applyTheme, THEMES } from './a11y'

// The first paint of a website page (issue #4: flash of unstyled content on
// reload). Adapted from 213da57:apps/web: Angular renders each page on the server and
// hydrates it in the browser instead of replacing prerendered markup, so:
// - the server document is styled before any script runs (stylesheet or
//   inlined critical CSS in <head>, never injected by a module script);
// - it has the application's site frame, so nothing moves when the
//   application takes over;
// - hydration keeps the server's DOM: the application never empties or
//   re-creates the page.
// These hold on a cold cache and a slow network alike: none depends on timing.

const PAGES = [
  { path: '/', section: 'Trang chủ' },
  { path: '/products', section: 'Sản phẩm' },
  { path: '/contact', section: 'Liên hệ' },
]
const VIEWPORTS = {
  desktop: { width: 1280, height: 800 },
  mobile: { width: 375, height: 812 },
}

/** The application's scripts: the built entry and its chunks. */
const SCRIPTS = /\/(main|polyfills|chunk)-[\w-]+\.js$/

/** Opens `path` as the server sent it: the application never starts. */
async function openServerDocument(page: Page, path: string) {
  // Leave the previous page first. An application still loading lazy chunks would see them blocked, take them for a
  // stale build (reloadOnStaleChunk) and reload its own address, aborting the navigation below.
  await page.goto('about:blank')
  await page.route(SCRIPTS, (route) => route.abort())
  await page.goto(path)
  await expect(page.locator('vs-root main'), 'the server renders the page').toHaveCount(1)
  // Hydration removes the server's `ngh` markers: still there, nothing ran.
  await expect(page.locator('vs-root[ngh]'), 'the application has not started').toHaveCount(1)
  await page.evaluate(() => document.fonts.ready)
}

async function openApplication(page: Page, path: string) {
  await page.unroute(SCRIPTS)
  await page.goto(path)
  await expect(page.locator('vs-root[ngh]'), 'the application has hydrated the page').toHaveCount(0)
  await expect(page.locator('vs-root main')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** Position, size and colors of the site frame: header, brand, navigation and main column. */
function measureFrame(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('vs-root')
    if (!root?.firstElementChild) throw new Error('nothing rendered')
    const frame = root.firstElementChild
    const box = (element: Element | null) => {
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) }
    }
    const header = root.querySelector('header')
    const nav = root.querySelector('nav[aria-label="Điều hướng website"]')
    const main = root.querySelector('main')
    const mainBox = box(main)
    const theme = header?.querySelector('select') ?? null
    const staff = header?.querySelector('a.site-sign-in') ?? null
    const menu = header?.querySelector('button[aria-label="Menu điều hướng"]') ?? null
    return {
      pageBackground: getComputedStyle(frame).backgroundColor,
      header: box(header),
      headerBackground: header && getComputedStyle(header).backgroundColor,
      brand: box(header?.querySelector('a[href="/"]') ?? null),
      theme: theme && {
        box: box(theme),
        label: theme.labels[0]?.textContent,
        colors: `${getComputedStyle(theme).color} on ${getComputedStyle(theme).backgroundColor}, border ${getComputedStyle(theme).borderColor}`,
        chevron: `${getComputedStyle(theme).backgroundImage} at ${getComputedStyle(theme).backgroundPosition}, ${getComputedStyle(theme).backgroundSize}`,
      },
      staff: staff && {
        href: staff.getAttribute('href'),
        box: box(staff),
        text: (staff as HTMLElement).innerText.trim(),
        color: getComputedStyle(staff).color,
      },
      menu: menu && { box: box(menu), color: getComputedStyle(menu).color },
      links: [...(nav?.querySelectorAll('a') ?? [])].map((link) => ({
        text: link.textContent.trim(),
        box: box(link),
        current: link.getAttribute('aria-current'),
        color: getComputedStyle(link).color,
        underline: `${getComputedStyle(link).textDecorationLine} ${getComputedStyle(link).textDecorationColor} ${getComputedStyle(link).textUnderlineOffset}`,
        font: `${getComputedStyle(link).fontWeight} ${getComputedStyle(link).fontSize} ${getComputedStyle(link).fontFamily}`,
      })),
      // The content differs (crawler content against the application's
      // page); the column it sits in does not.
      main: mainBox && { x: mainBox.x, y: mainBox.y, width: mainBox.width },
      mainPadding: main && getComputedStyle(main).padding,
    }
  })
}

test.describe('website first paint', { tag: '@website' }, () => {
  test('the stylesheet is render-blocking, not injected by a script', async ({ page }) => {
    await openServerDocument(page, '/')
    const styles = await page.evaluate(() => ({
      head: [...document.querySelectorAll('head link[rel="stylesheet"], head style')].filter(
        (element) => (element as HTMLLinkElement | HTMLStyleElement).sheet,
      ).length,
      body: document.querySelectorAll('body link[rel="stylesheet"], body style').length,
      font: getComputedStyle(document.body).fontFamily,
      header: Math.round(document.querySelector('vs-root header')?.getBoundingClientRect().height ?? 0),
    }))
    expect(styles.head, 'a loaded stylesheet (or inlined critical CSS) in <head>').toBeGreaterThan(0)
    expect(styles.body, 'no stylesheet outside <head>').toBe(0)
    expect(styles.font).toContain('Be Vietnam Pro')
    expect(styles.header, 'the header is laid out before any script').toBeGreaterThanOrEqual(56)
  })

  // The page is painted with the styles inlined in it before the stylesheet arrives. A rule missing among them moves
  // everything below it when it does.
  for (const [name, viewport] of Object.entries(VIEWPORTS)) {
    test(`nothing moves when the stylesheet arrives (${name})`, async ({ page }) => {
      await page.setViewportSize(viewport)
      const tops = () =>
        page.evaluate(() =>
          [...document.querySelectorAll('main *:not(svg, svg *)')]
            .map((element) => ({
              element: `${element.tagName} ${element.className}`,
              top: Math.round(element.getBoundingClientRect().top),
            }))
            .filter(({ top }) => top < innerHeight),
        )
      await openServerDocument(page, '/products')
      // A stack without a published product has no product page.
      const products = await page
        .locator('main a[href^="/products/"]')
        .evaluateAll((links) => links.map((link) => link.getAttribute('href')))
      for (const path of [...PAGES.map((one) => one.path), ...products.slice(0, 1).map(String)]) {
        await openServerDocument(page, path)
        const styled = await tops()
        expect(styled.length, path).toBeGreaterThan(10)
        await page.route('**/*.css', (route) => route.abort())
        await openServerDocument(page, path)
        expect(await tops(), path).toEqual(styled)
        await page.unroute('**/*.css')
      }
    })
  }

  for (const theme of THEMES) {
    for (const [name, viewport] of Object.entries(VIEWPORTS)) {
      test(`the server document has the application's frame (${theme}, ${name})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await applyTheme(page, theme)
        for (const { path, section } of PAGES) {
          await openServerDocument(page, path)
          expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(false)
          const server = await measureFrame(page)
          await openApplication(page, path)
          const application = await measureFrame(page)

          expect(server.links.find((link) => link.current === 'page')?.text, `${path} marks its section`).toBe(section)
          expect(application.theme, 'the fixed-light header has no theme selector').toBeNull()
          expect(server.theme, 'the server document has no theme selector').toBeNull()
          expect(server.staff?.href, 'sign-in leaves for Keycloak even before hydration').toBe('/api/auth/login?returnUrl=%2Fdashboard')
          expect(server, `${path}: the server document's frame matches the application's`).toEqual(application)
        }
      })
    }
  }

  test('the closed mobile navigation stays hidden while the application starts', async ({ page }) => {
    await page.setViewportSize(VIEWPORTS.mobile)
    // Records every state of the panel's class, from the first byte to the end of hydration.
    await page.addInitScript(() => {
      const record = { states: [] as boolean[] }
      ;(window as unknown as { panel: typeof record }).panel = record
      new MutationObserver(() => {
        const panel = document.getElementById('site-navigation-panel')
        if (panel) record.states.push(panel.classList.contains('hidden'))
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
    })
    for (const { path } of PAGES) {
      await page.goto(path)
      await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Menu điều hướng' })).toHaveAttribute('aria-expanded', 'false')
      await page.evaluate(() => document.fonts.ready)
      const states = await page.evaluate(() => (window as unknown as { panel: { states: boolean[] } }).panel.states)
      expect(states.length, path).toBeGreaterThan(0)
      expect(states.every(Boolean), `${path}: the panel lost its hidden class during start-up`).toBe(true)
    }
  })

  test('hydration keeps the server content: the page is never emptied or re-created', async ({ page }) => {
    // Remembers the first <main> the parser creates and whether the root was
    // ever emptied, from the first byte.
    await page.addInitScript(() => {
      const record = { emptied: false, first: null as Element | null }
      ;(window as unknown as { firstPaint: typeof record }).firstPaint = record
      new MutationObserver(() => {
        const root = document.querySelector('vs-root')
        if (!root) return
        const main = root.querySelector('main')
        if (main && !record.first) record.first = main
        if (record.first && root.childElementCount === 0) record.emptied = true
      }).observe(document, { childList: true, subtree: true })
    })
    for (const { path } of PAGES) {
      await page.goto(path)
      await expect(page.locator('vs-root[ngh]')).toHaveCount(0)
      await expect(page.locator('vs-root main')).toBeVisible()
      const result = await page.evaluate(() => {
        const record = (window as unknown as { firstPaint: { emptied: boolean; first: Element | null } }).firstPaint
        return { emptied: record.emptied, same: record.first !== null && record.first === document.querySelector('vs-root main') }
      })
      expect(result, path).toEqual({ emptied: false, same: true })
    }
  })
})

test('what a visitor types before the page hydrates stays in the lead form', { tag: '@website' }, async ({ page }) => {
  const held: (() => void)[] = []
  let released = false
  await page.route(SCRIPTS, (route) => {
    if (released) return route.continue()
    held.push(() => void route.continue())
    return undefined
  })
  // The scripts are held, so the page never finishes loading until they start.
  await page.goto('/contact', { waitUntil: 'commit' })
  const form = page.getByRole('form', { name: 'Để lại số điện thoại' })
  await form.getByLabel('Họ tên', { exact: true }).fill('Khách thử gõ sớm')
  await form.getByLabel('Số điện thoại', { exact: true }).fill('0900 000 001')
  await form.getByLabel('Nhu cầu của bạn', { exact: true }).fill('Cần tư vấn máy pha')
  await form.getByRole('checkbox').check()
  await expect(page.locator('vs-root[ngh]'), 'the application has not started').toHaveCount(1)
  released = true
  for (const load of held) load()
  await expect(page.locator('vs-root[ngh]'), 'the application has hydrated the page').toHaveCount(0)
  await page.waitForLoadState('networkidle')
  await expect(form.getByLabel('Họ tên', { exact: true })).toHaveValue('Khách thử gõ sớm')
  await expect(form.getByLabel('Số điện thoại', { exact: true })).toHaveValue('0900 000 001')
  await expect(form.getByLabel('Nhu cầu của bạn', { exact: true })).toHaveValue('Cần tư vấn máy pha')
  await expect(form.getByRole('checkbox')).toBeChecked()
})

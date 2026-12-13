import { expect, type Page, test } from '@playwright/test'
import { applyTheme, THEMES } from './a11y'

// The first paint of a website page (issue #4: flash of unstyled content on
// reload). The server renders each page into #root (apps/server/src/website)
// and the application replaces that content when it starts. What a visitor
// sees first is the server document, so:
// - it is styled before any script runs: the stylesheet is linked from the
//   document's <head>, render-blocking, never injected by a module script;
// - it has the application's site frame, so nothing moves when the
//   application takes over;
// - the application replaces it in one commit, never with an empty root.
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

/** The application's entry module: Vite's source module, or the built entry chunk. */
const ENTRY = /\/src\/main\.tsx(?:\?.*)?$|\/assets\/index-[\w-]+\.js$/

/** Opens `path` as the server sent it: the inline theme script runs, the application never starts. */
async function openServerDocument(page: Page, path: string) {
  await page.route(ENTRY, (route) => route.abort())
  await page.goto(path)
  await expect(page.locator('#root > [data-prerendered]'), 'the server renders the page into #root').toHaveCount(1)
  await page.evaluate(() => document.fonts.ready)
}

async function openApplication(page: Page, path: string) {
  await page.unroute(ENTRY)
  await page.goto(path)
  await expect(page.locator('#root > [data-prerendered]')).toHaveCount(0)
  await expect(page.locator('#root main')).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

/** Position, size and colors of the site frame: header, brand, navigation and main column. */
function measureFrame(page: Page) {
  return page.evaluate(() => {
    const root = document.getElementById('root')!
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
    const staff = header?.querySelector('a[href="/dashboard"]') ?? null
    const menu = header?.querySelector('button[aria-label="Menu điều hướng"]') ?? null
    return {
      pageBackground: getComputedStyle(root.firstElementChild!).backgroundColor,
      header: box(header),
      headerBackground: header && getComputedStyle(header).backgroundColor,
      brand: box(header?.querySelector('a[href="/"]') ?? null),
      theme: theme && {
        box: box(theme),
        label: theme.labels?.[0]?.textContent,
        colors: `${getComputedStyle(theme).color} on ${getComputedStyle(theme).backgroundColor}, border ${getComputedStyle(theme).borderColor}`,
        chevron: `${getComputedStyle(theme).backgroundImage} at ${getComputedStyle(theme).backgroundPosition}, ${getComputedStyle(theme).backgroundSize}`,
      },
      staff: staff && { box: box(staff), text: (staff as HTMLElement).innerText.trim(), color: getComputedStyle(staff).color },
      menu: menu && { box: box(menu), color: getComputedStyle(menu).color },
      links: [...(nav?.querySelectorAll('a') ?? [])].map((link) => ({
        text: link.textContent?.trim(),
        box: box(link),
        current: link.getAttribute('aria-current'),
        color: getComputedStyle(link).color,
        underline: getComputedStyle(link).borderBottomColor,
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
      linked: [...document.querySelectorAll('head link[rel="stylesheet"]')].filter((link) => (link as HTMLLinkElement).sheet).length,
      injected: document.querySelectorAll('style[data-vite-dev-id]').length,
      font: getComputedStyle(document.body).fontFamily,
      frame: getComputedStyle(document.querySelector('[data-prerendered]')!).display,
    }))
    expect(styles.linked, 'a loaded <link rel="stylesheet"> in <head>').toBeGreaterThan(0)
    expect(styles.injected, 'no stylesheet injected by a module script').toBe(0)
    expect(styles.font).toContain('Be Vietnam Pro')
    expect(styles.frame).toBe('flex')
  })

  for (const theme of THEMES) {
    for (const [name, viewport] of Object.entries(VIEWPORTS)) {
      test(`the server document has the application's frame (${theme}, ${name})`, async ({ page }) => {
        await page.setViewportSize(viewport)
        await applyTheme(page, theme)
        for (const { path, section } of PAGES) {
          await openServerDocument(page, path)
          expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(theme === 'dark')
          const server = await measureFrame(page)
          await openApplication(page, path)
          const application = await measureFrame(page)

          expect(server.links.find((link) => link.current === 'page')?.text, `${path} marks its section`).toBe(section)
          // NativeSelect's chevron, stroked in the theme's --faint color.
          expect(application.theme?.chevron, 'the theme select shows its chevron').toContain(
            theme === 'dark' ? "stroke='%23a8abaf'" : "stroke='%2371777d'",
          )
          expect(server, `${path}: the server document's frame matches the application's`).toEqual(application)
        }
      })
    }
  }

  test('the application replaces the server content in one step, never with an empty root', async ({ page }) => {
    // Records what #root holds after every DOM change, from the first byte.
    await page.addInitScript(() => {
      const states: string[] = []
      ;(window as unknown as { rootStates: string[] }).rootStates = states
      new MutationObserver(() => {
        const root = document.getElementById('root')
        if (!root) return
        const state = root.querySelector(':scope > [data-prerendered]') ? 'server' : root.childElementCount ? 'application' : 'empty'
        if (states.at(-1) !== state) states.push(state)
      }).observe(document, { childList: true, subtree: true })
    })
    for (const { path } of PAGES) {
      await page.goto(path)
      await expect(page.locator('#root main')).toBeVisible()
      await expect(page.locator('#root > [data-prerendered]')).toHaveCount(0)
      const states = await page.evaluate(() => (window as unknown as { rootStates: string[] }).rootStates)
      // The parser may report the root before its content arrives.
      expect(states.slice(states.indexOf('server')), path).toEqual(['server', 'application'])
    }
  })
})

import { expect, type Page, test } from '@playwright/test'
import { applyTheme, check, THEMES } from './a11y'

// Regression for the public website header: the navigation must never scroll,
// wrap or clip, and below 768 px it moves into a menu the bar's button opens.

const NAV_LABELS = ['Trang chủ', 'Sản phẩm', 'Liên hệ']

/** Scrollable header boxes, document overflow and how many lines each link takes. */
async function headerLayout(page: Page) {
  return page.getByRole('banner').evaluate((header) => {
    const scrollable = [header, ...header.querySelectorAll('*')].filter((element) => {
      const style = getComputedStyle(element)
      const scrolls = /auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)
      return scrolls && (element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight)
    })
    const links = [...header.querySelectorAll('nav a')].filter((link) => link.checkVisibility())
    return {
      scrollable: scrollable.length,
      pageOverflowsX: document.documentElement.scrollWidth > window.innerWidth,
      barHeight: Math.round(header.firstElementChild?.getBoundingClientRect().height ?? 0),
      lines: links.map((link) => {
        const range = document.createRange()
        range.selectNodeContents(link)
        return range.getClientRects().length
      }),
      clipped: links.some((link) => {
        const box = link.getBoundingClientRect()
        return box.left < 0 || box.right > window.innerWidth
      }),
    }
  })
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng website' })
const menuButton = (page: Page) => page.getByRole('button', { name: 'Menu điều hướng' })

/** Opens `path` once the application has replaced the server-rendered header (which looks the same). */
async function openPage(page: Page, path: string) {
  await page.goto(path)
  await expect(page.locator('#root > [data-prerendered]')).toHaveCount(0)
}

for (const width of [1440, 1024, 768]) {
  test(`website header keeps its links on one row at ${width} px`, { tag: '@website' }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    for (const path of ['/', '/products', '/contact']) {
      await openPage(page, path)
      await expect(nav(page)).toBeVisible()
      await expect(menuButton(page)).toBeHidden()
      expect(await headerLayout(page)).toEqual({ scrollable: 0, pageOverflowsX: false, barHeight: 56, lines: [1, 1, 1], clipped: false })
    }
  })
}

for (const width of [390, 320]) {
  test(`website header opens its navigation from a menu at ${width} px`, { tag: '@website' }, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await page.goto('/')
    await expect(nav(page)).toBeHidden()
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false')
    expect(await headerLayout(page)).toEqual({ scrollable: 0, pageOverflowsX: false, barHeight: 56, lines: [], clipped: false })

    await menuButton(page).click()
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true')
    for (const label of NAV_LABELS) await expect(nav(page).getByRole('link', { name: label })).toBeVisible()
    await expect(page.getByRole('banner').getByLabel('Giao diện').filter({ visible: true })).toBeVisible()
    expect(await headerLayout(page)).toMatchObject({ scrollable: 0, pageOverflowsX: false, lines: [1, 1, 1], clipped: false })

    await page.keyboard.press('Escape')
    await expect(nav(page)).toBeHidden()
    await expect(menuButton(page)).toBeFocused()

    await menuButton(page).click()
    await nav(page).getByRole('link', { name: 'Sản phẩm' }).click()
    await expect(page).toHaveURL(/\/products$/)
    await expect(nav(page)).toBeHidden()
  })
}

for (const theme of THEMES) {
  test(`website mobile menu is accessible in ${theme}`, { tag: '@website' }, async ({ page }) => {
    await applyTheme(page, theme)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/contact')
    await menuButton(page).click()
    await expect(nav(page).getByRole('link', { name: 'Liên hệ' })).toHaveAttribute('aria-current', 'page')
    await check(page, `${theme}-site-menu-mobile`)
  })
}

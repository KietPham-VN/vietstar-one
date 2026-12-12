import { type Browser, type Page, test } from '@playwright/test'
import { adminContext, adminCredentials, expect, expectDashboard, login, logout, text } from './support'

// Light is the default everywhere, also when the operating system is dark.
// The operating system is followed only after the user picks System.

const STORAGE_KEY = 'vietstar.theme'
const PUBLIC_ROUTES = ['/', '/products', '/contact', '/login', '/forgot-password']

async function appearance(page: Page) {
  return page.evaluate(() => ({
    dark: document.documentElement.classList.contains('dark'),
    scheme: getComputedStyle(document.documentElement).colorScheme,
  }))
}

async function expectTheme(page: Page, theme: 'light' | 'dark') {
  await expect.poll(async () => (await appearance(page)).dark).toBe(theme === 'dark')
  expect((await appearance(page)).scheme).toBe(theme)
}

const themeControl = (page: Page) => page.getByRole('combobox', { name: text.ui.theme.label }).first()

async function choose(page: Page, option: 'light' | 'dark' | 'system') {
  await themeControl(page).selectOption(option)
}

async function freshPage(browser: Browser, colorScheme: 'light' | 'dark') {
  const context = await browser.newContext({ colorScheme })
  return { context, page: await context.newPage() }
}

test.describe('default theme', () => {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`a first visit opens in Light when the system is ${colorScheme}`, async ({ browser }) => {
      const { context, page } = await freshPage(browser, colorScheme)
      for (const route of PUBLIC_ROUTES) {
        await page.goto(route)
        // The server-rendered document is already light before the app loads.
        await page.waitForLoadState('domcontentloaded')
        await expectTheme(page, 'light')
        await expect(themeControl(page)).toHaveValue('light')
      }
      expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBeNull()
      await context.close()
    })
  }

  test('a saved value this version does not know falls back to Light', async ({ browser }) => {
    const { context, page } = await freshPage(browser, 'dark')
    await page.addInitScript((key) => localStorage.setItem(key, 'midnight'), STORAGE_KEY)
    await page.goto('/products')
    await expectTheme(page, 'light')
    await context.close()
  })
})

test.describe('chosen theme', () => {
  test('Dark is remembered across reloads, public pages and sign-in pages', async ({ browser }) => {
    const { context, page } = await freshPage(browser, 'light')
    await page.goto('/')
    await choose(page, 'dark')
    await expectTheme(page, 'dark')
    expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe('dark')
    await page.reload()
    await expectTheme(page, 'dark')
    for (const route of ['/products', '/contact', '/login']) {
      await page.goto(route)
      await page.waitForLoadState('domcontentloaded')
      await expectTheme(page, 'dark')
    }
    await choose(page, 'light')
    await expectTheme(page, 'light')
    await page.reload()
    await expectTheme(page, 'light')
    await context.close()
  })

  test('System follows the operating system, also while the page is open', async ({ browser }) => {
    const { context, page } = await freshPage(browser, 'dark')
    await page.goto('/login')
    await expectTheme(page, 'light')
    await choose(page, 'system')
    await expectTheme(page, 'dark')
    await page.emulateMedia({ colorScheme: 'light' })
    await expectTheme(page, 'light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.reload()
    await expectTheme(page, 'dark')
    await context.close()
  })

  test('staff pages share the choice with the public website', async ({ browser }) => {
    const { context, page } = await adminContext(browser, { colorScheme: 'dark' })
    await expectTheme(page, 'light')
    await choose(page, 'dark')
    await expectTheme(page, 'dark')
    for (const route of ['/admin/products', '/profile', '/']) {
      await page.goto(route)
      await expectTheme(page, 'dark')
    }
    await context.close()
  })

  test('signing in and out keeps the chosen theme', async ({ browser }) => {
    const { context, page } = await freshPage(browser, 'light')
    const admin = adminCredentials()
    await page.goto('/login')
    await choose(page, 'dark')
    await login(page, admin.identifier, admin.password)
    await expectDashboard(page)
    await expectTheme(page, 'dark')
    await logout(page)
    await expectTheme(page, 'dark')
    await context.close()
  })
})

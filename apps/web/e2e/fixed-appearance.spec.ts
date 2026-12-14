import { expect, test } from '@playwright/test'
import { check } from './a11y'
import { holdSignInRedirect } from './support'

for (const colorScheme of ['light', 'dark'] as const) {
  for (const stored of ['dark', 'system'] as const) {
    test(`fixed light appearance with ${colorScheme} OS and saved ${stored}`, { tag: '@website' }, async ({ page }) => {
      await page.emulateMedia({ colorScheme })
      await page.addInitScript((value) => {
        localStorage.setItem('vietstar.theme', value)
      }, stored)
      await holdSignInRedirect(page)
      for (const path of ['/', '/products', '/contact', '/login']) {
        await page.goto(path)
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
        await expect(page.getByRole('combobox', { name: 'Giao diện' })).toHaveCount(0)
        await expect(page.locator('html')).not.toHaveClass(/\bdark\b/)
        expect(await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme)).toBe('light')
        await check(page, `fixed-light-${colorScheme}-${stored}-${path.slice(1) || 'home'}`)
      }
      await page.emulateMedia({ colorScheme: colorScheme === 'light' ? 'dark' : 'light' })
      expect(await page.locator('html').evaluate((element) => getComputedStyle(element).colorScheme)).toBe('light')
    })
  }
}

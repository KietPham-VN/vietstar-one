import { expect, test } from '@playwright/test'
import { applyTheme, check, THEMES } from './a11y'
import { holdSignInRedirect } from './support'

test.use({ locale: 'en-GB' })

for (const theme of THEMES) {
  test(`Vietnamese UI ignores saved English preference in ${theme}`, { tag: '@website' }, async ({ page }) => {
    await applyTheme(page, theme)
    await page.addInitScript(() => {
      localStorage.setItem('vietstar.language', 'en')
    })
    await holdSignInRedirect(page)

    for (const [path, heading] of [
      ['/', 'Thiết bị pha chế cà phê cho quán và doanh nghiệp'],
      ['/products', 'Danh mục sản phẩm'],
      ['/contact', 'Liên hệ'],
      ['/login', 'Đăng nhập'],
    ] as const) {
      await page.goto(path)
      await expect(page.locator('html')).toHaveAttribute('lang', 'vi')
      await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible()
      await expect(page.getByRole('combobox', { name: /Ngôn ngữ|Language/ })).toHaveCount(0)
      await check(page, `${theme}-vietnamese-only-${path.slice(1) || 'home'}`)
    }
  })
}

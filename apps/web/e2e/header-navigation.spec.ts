import { expect, test } from '@playwright/test'
import { applyTheme, check, THEMES } from './a11y'

for (const theme of THEMES) {
  for (const width of [390, 768, 1280]) {
    test(`website header has no scrollbar at ${width}px in ${theme}`, { tag: '@website' }, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await applyTheme(page, theme)
      await page.goto('/')
      await expect(page.locator('#root > [data-prerendered]')).toHaveCount(0)
      if (width < 768) await page.getByRole('button', { name: 'Menu điều hướng' }).click()
      const navigation = page.getByRole('navigation', { name: 'Điều hướng website' })
      const contact = navigation.getByRole('link', { name: 'Liên hệ', exact: true })
      await expect(contact).toBeVisible()
      await page.evaluate(() => document.fonts.ready)

      expect(
        await navigation.evaluate((element) => {
          const style = getComputedStyle(element)
          return {
            horizontal: /auto|scroll/.test(style.overflowX) && element.scrollWidth > element.clientWidth,
            vertical: /auto|scroll/.test(style.overflowY) && element.scrollHeight > element.clientHeight,
          }
        }),
      ).toEqual({ horizontal: false, vertical: false })

      await contact.focus()
      await expect(contact).toBeFocused()
      await check(page, `${theme}-header-${width}`)
      await contact.press('Enter')
      await expect(page).toHaveURL(/\/contact$/)
    })
  }
}

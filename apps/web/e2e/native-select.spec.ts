import { expect, test } from './support'

// Ported from 213da57:apps/web components/native-select.test.tsx: the shared native select (`vs-native-select`, used by the
// catalog filters and the access editors) keeps the surface background and its chevron, with room for it, whatever
// width the page gives it. Checked on computed styles in a real browser.
test('native selects keep the surface background and the chevron', { tag: '@website' }, async ({ page }) => {
  await page.goto('/products')
  const selects = page.locator('select.vs-native-select')
  await expect(selects).toHaveCount(2)
  for (const select of await selects.all()) {
    const style = await select.evaluate((element) => {
      const computed = getComputedStyle(element)
      const surface = document.createElement('div')
      surface.style.background = 'var(--surface)'
      document.body.append(surface)
      const expected = getComputedStyle(surface).backgroundColor
      surface.remove()
      return {
        appearance: computed.appearance,
        image: computed.backgroundImage,
        paddingRight: Number.parseFloat(computed.paddingRight),
        background: computed.backgroundColor,
        expected,
      }
    })
    expect(style.appearance).toBe('none')
    expect(style.image).toContain('svg')
    expect(style.paddingRight).toBeGreaterThanOrEqual(28)
    expect(style.background).toBe(style.expected)
  }
})

import { expect, type Locator, type Page } from '@playwright/test'
import { open, test } from './gallery'
import { expectStill } from './layout'

// The hint of the application (src/app/shared/ui/hint.ts) in a real browser. A native title is drawn by the browser
// itself and is in no screenshot: what these tests can see is the attribute, on an element or around it.

const NAME = 'Cà phê hạt rang mộc Buôn Ma Thuột, túi một ki-lô-gam'
const hint = (page: Page) => page.locator('vs-hint-panel')
const refresh = (page: Page) => page.getByRole('button', { name: 'Tải lại danh sách sản phẩm' })
/** Longer than any hint takes to appear or to leave. */
const rest = async (page: Page) => {
  // eslint-disable-next-line sonarjs/no-fixed-wait-in-tests -- that nothing appears or leaves is no condition to wait for
  await page.waitForTimeout(700)
}

/** Whether the whole hint is inside the window. */
async function expectInside(page: Page, panel: Locator): Promise<void> {
  const box = await panel.boundingBox()
  const { width = 0, height = 0 } = page.viewportSize() ?? {}
  expect(box).not.toBeNull()
  if (!box) return
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(width)
  expect(box.y + box.height).toBeLessThanOrEqual(height)
}

for (const path of [
  '/staff-list',
  '/staff-form',
  '/staff-detail/p-01',
  '/report',
  '/leads',
  '/states',
  '/hints',
  '/pos-sheet',
  '/public-card',
]) {
  test(`the browser has no hint of its own on ${path}`, async ({ page }) => {
    await open(page, path, 1363)
    await expect(page.locator('[title]:not(iframe)')).toHaveCount(0)
  })
}

test('the pointer resting on the text or the empty part of a row shows nothing', async ({ page }) => {
  await open(page, '/hints', 1363)
  const row = page.locator('tr', { has: page.getByTestId('row-1') })
  const before = await row.evaluate((element) => getComputedStyle(element).backgroundColor)
  for (const position of [
    { x: 30, y: 15 },
    { x: 400, y: 15 },
  ]) {
    await row.hover({ position })
    await rest(page)
    await expect(hint(page)).toHaveCount(0)
    expect(await row.evaluate((element) => element.closest('[title]'))).toBeNull()
  }
  expect(await row.evaluate((element) => getComputedStyle(element).backgroundColor), 'the row is still highlighted').not.toBe(before)
})

for (const width of [390, 768, 1280, 1440]) {
  test(`an icon at the page edge is named by the pointer and the keyboard at ${String(width)} px`, async ({ page }) => {
    await open(page, '/hints', width)
    const fixed = { title: page.getByRole('heading', { level: 1 }), icon: refresh(page), panel: page.locator('vs-panel').first() }
    await expectStill(page, fixed, 'the hint', async () => {
      await refresh(page).hover()
      await expect(hint(page)).toHaveText('Tải lại danh sách sản phẩm')
    })
    await expectInside(page, hint(page))
    // Onto the hint, slowly enough to cross the gap, and away.
    await hint(page).hover()
    await rest(page)
    await expect(hint(page)).toBeVisible()
    await page.mouse.move(5, 890)
    await expect(hint(page)).toHaveCount(0)

    await refresh(page).focus()
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.press('Tab')
    await expect(refresh(page)).toBeFocused()
    await expect(hint(page)).toHaveText('Tải lại danh sách sản phẩm')
    await page.keyboard.press('Escape')
    await expect(hint(page)).toHaveCount(0)
    await expect(refresh(page)).toBeFocused()
  })
}

test('a cut text has a hint until the window gives it room, without a reload', async ({ page }) => {
  await open(page, '/hints', 390)
  await page.getByTestId('cut-link').hover()
  await expect(hint(page)).toHaveText(NAME)
  await expectInside(page, hint(page))
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(hint(page)).toHaveCount(0)
  for (const cut of ['cut-link', 'cut-text', 'cut-label']) {
    await page.getByTestId(cut).hover()
    await rest(page)
    await expect(hint(page)).toHaveCount(0)
  }
  await page.setViewportSize({ width: 390, height: 900 })
  await page.mouse.move(5, 890)
  for (const cut of ['cut-text', 'cut-label']) {
    await page.getByTestId(cut).hover()
    await expect(hint(page)).toHaveText(NAME)
    await page.mouse.move(5, 890)
    await expect(hint(page)).toHaveCount(0)
  }
})

test('a link that keeps the focus has its hint whenever the window cuts it, until Escape', async ({ page }) => {
  await open(page, '/hints', 1440)
  await refresh(page).focus()
  await page.keyboard.press('Tab')
  await expect(page.getByTestId('cut-link')).toBeFocused()
  for (const width of [390, 1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(hint(page)).toHaveCount(width === 390 ? 1 : 0)
  }
  await expect(hint(page)).toHaveText(NAME)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.setViewportSize({ width: 390, height: 900 })
  await rest(page)
  await expect(hint(page)).toHaveCount(0)
})

test('the keyboard scrolls a table to its action and the hint is there', async ({ page }) => {
  await open(page, '/hints', 390)
  await page.getByTestId('scroller').focus()
  await page.keyboard.press('Tab')
  const action = page.getByRole('button', { name: 'Xóa ảnh 1' })
  await expect(action).toBeFocused()
  await expect(action).toBeInViewport()
  await expect(hint(page)).toHaveText('Xóa ảnh 1')
  await expectInside(page, hint(page))
  await page.keyboard.press('Tab')
  await expect(hint(page)).toHaveText('Xóa ảnh 2')
  // Scrolled out of the table, the focused button takes its hint with it.
  await page.getByTestId('scroller').evaluate((element) => {
    element.scrollLeft = 0
  })
  await expect(page.getByRole('button', { name: 'Xóa ảnh 2' })).not.toBeInViewport()
  await expect(hint(page)).toHaveCount(0)
})

test('Escape closes the hint in a dialog first, then the dialog', async ({ page }) => {
  await open(page, '/hints', 1024)
  await page.getByRole('button', { name: 'Mở hộp thoại' }).click()
  await page.getByRole('button', { name: 'Bỏ dòng 1' }).hover()
  await expect(hint(page)).toHaveText('Bỏ dòng 1')
  await page.keyboard.press('Escape')
  await expect(hint(page)).toHaveCount(0)
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('a detail is the description of its control', async ({ page }) => {
  await open(page, '/hints', 1024)
  const box = page.getByRole('checkbox', { name: 'Khóa / mở khóa' })
  await expect(box).toHaveAccessibleDescription('Vô hiệu hóa và kích hoạt lại tài khoản')
  await page.getByText('Khóa / mở khóa').hover()
  await expect(hint(page)).toHaveText('Vô hiệu hóa và kích hoạt lại tài khoản')
  await expect(hint(page)).toHaveAttribute('aria-hidden', 'true')
})

test('the hint has no motion, whether or not the reader asks for less', async ({ page }) => {
  await open(page, '/hints', 1024)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await refresh(page).hover()
  await expect(hint(page)).toBeVisible()
  expect(await hint(page).evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0)
})

test.describe('with a finger', () => {
  test.use({ hasTouch: true })

  test('one tap acts at once, and a tap on a cut text shows all of it', async ({ page }) => {
    await open(page, '/hints', 390)
    await page.getByRole('button', { name: 'Mở hộp thoại' }).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.getByRole('button', { name: 'Bỏ dòng 1' }).tap()
    await rest(page)
    await expect(hint(page)).toHaveCount(0)
    await page.getByRole('button', { name: 'Đóng' }).tap()
    await page.getByTestId('cut-text').tap()
    await expect(hint(page)).toHaveText(NAME)
    await expectInside(page, hint(page))
    await page.getByRole('heading', { level: 1 }).tap()
    await expect(hint(page)).toHaveCount(0)
    await page.getByText('Khóa / mở khóa').tap()
    await expect(page.getByRole('checkbox', { name: 'Khóa / mở khóa' })).toBeChecked()
    await rest(page)
    await expect(hint(page)).toHaveText('Vô hiệu hóa và kích hoạt lại tài khoản')
    await page.getByTestId('cut-link').tap()
    await expect(page).toHaveURL(/\/$/)
    await expect(hint(page)).toHaveCount(0)
  })
})

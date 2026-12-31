import { expect, type Page } from '@playwright/test'
import { unfold } from '../side-menu'
import { openStaff, test } from './staff-pages'

// The side menu of someone who may open every page: the longest there is.

const menu = (page: Page) => page.getByRole('navigation', { name: 'Điều hướng chính' })
const overflow = (page: Page) => menu(page).evaluate((element) => element.scrollHeight - element.clientHeight)
const heights = async (page: Page) => {
  const boxes = await Promise.all((await menu(page).getByRole('link').all()).map((link) => link.boundingBox()))
  return [...new Set(boxes.map((box) => box?.height))]
}

test('all pages, every section open, fit a window of 768 px without scrolling, wide and collapsed', async ({ page }) => {
  await openStaff(page, '/dashboard', 1366, 768)
  await unfold(menu(page))
  await expect(menu(page).getByRole('link')).toHaveCount(15)
  expect(await heights(page)).toEqual([32])
  expect(await overflow(page)).toBe(0)
  await page.getByRole('button', { name: 'Thu gọn thanh điều hướng' }).click()
  await expect(menu(page).getByRole('link', { name: 'Nhật ký kiểm tra' })).toBeInViewport({ ratio: 1 })
  expect(await overflow(page)).toBe(0)
})

test('a lower window scrolls to the open page and says when more is below', async ({ page }) => {
  await openStaff(page, '/dashboard', 1366, 600)
  await unfold(menu(page))
  await expect(page.getByTestId('menu-more')).toBeVisible()
  await openStaff(page, '/admin/audit', 1366, 600)
  await expect(menu(page).locator('[aria-current="page"]')).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('menu-more')).toBeHidden()
})

test('a section opened further down leaves the menu where it is, and a page found by search is brought into view', async ({ page }) => {
  await openStaff(page, '/dashboard', 1366, 420)
  await unfold(menu(page))
  const last = menu(page).getByRole('button', { name: 'Quản trị truy cập' })
  await last.click()
  await expect(last).toHaveAttribute('aria-expanded', 'false')
  await menu(page).evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  const before = await menu(page).evaluate((element) => element.scrollTop)
  expect(before).toBeGreaterThan(100)
  await last.click()
  await expect(page.getByTestId('menu-more')).toBeVisible()
  expect(await menu(page).evaluate((element) => element.scrollTop)).toBe(before)

  await last.click()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Tìm trang và thao tác' }).fill('nhật ký kiểm tra')
  await page.keyboard.press('Enter')
  await expect(menu(page).locator('[aria-current="page"]')).toHaveText('Nhật ký kiểm tra')
  await expect(menu(page).locator('[aria-current="page"]')).toBeInViewport({ ratio: 1 })
})

test('the menu starts folded but for the section of the page, and a reload keeps what was opened', async ({ page }) => {
  await openStaff(page, '/dashboard', 1366, 768)
  await expect(menu(page).getByRole('link')).toHaveText(['Tổng quan'])
  await openStaff(page, '/admin/audit', 1366, 768)
  await expect(menu(page).getByRole('link')).toHaveCount(4)
  const title = menu(page).getByRole('button', { name: 'Thiết lập cửa hàng' })
  await expect(title.locator('svg')).toHaveCSS('rotate', '-90deg')
  await title.press('Enter')
  await expect(title.locator('svg')).toHaveCSS('rotate', 'none')
  await openStaff(page, '/dashboard', 1366, 768)
  await expect(menu(page).getByRole('link')).toHaveCount(8)
})

test('the drawer has rows for a finger, and the account menu holds the rest', async ({ page }) => {
  await openStaff(page, '/dashboard', 768, 1024)
  await page.getByRole('button', { name: 'Mở menu điều hướng' }).click()
  await unfold(page.getByRole('dialog').getByRole('navigation'))
  await expect(menu(page).getByRole('link')).toHaveCount(15)
  expect(await heights(page)).toEqual([44])
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Tài khoản' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Hồ sơ của tôi', 'Phiên đăng nhập', 'Xem website', 'Đăng xuất'])
})

test('the focus ring of the menu stands out from it', async ({ page }) => {
  await openStaff(page, '/dashboard', 1366, 768)
  await page.keyboard.press('Tab')
  for (const name of ['Vietstar One', 'Tổng quan']) {
    await page.keyboard.press('Tab')
    const link = page.locator('aside').getByRole('link', { name })
    await expect(link).toBeFocused()
    await expect(link).toHaveCSS('outline-color', 'rgb(238, 241, 245)')
  }
})

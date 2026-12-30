import { expect, type Page } from '@playwright/test'
import { openStaff, test } from './staff-pages'

// The filter bars of the staff lists: on a phone the search stays in sight and the other filters wait behind "Bộ lọc",
// so the first record is on the first screen (issue #202). The records of the stock history have a first screen of
// their own: the one "Xem lịch sử" goes to.

const main = (page: Page) => page.locator('#main')
const more = (page: Page) => main(page).getByRole('button', { name: /^Bộ lọc/ })

const LISTS = [
  { path: '/admin/users', table: 'Người dùng', field: 'Trạng thái' },
  { path: '/admin/products', table: 'Sản phẩm', field: 'Nhóm sản phẩm' },
  { path: '/admin/audit', table: 'Nhật ký kiểm tra', field: 'Hành động' },
  { path: '/operations/audit', table: 'Nhật ký vận hành', field: 'Chi nhánh' },
  { path: '/operations/stock?branch=Q1-NTMK', table: 'Lịch sử kho', field: 'Loại' },
]

for (const { path, table, field } of LISTS) {
  test(`${path}: a phone shows the first record, and the filters on demand`, async ({ page }) => {
    await openStaff(page, path, 390)
    if (table === 'Lịch sử kho') await main(page).getByRole('button', { name: 'Xem lịch sử kho của' }).last().click()
    const first = main(page).getByRole('table', { name: table }).locator('tbody tr').first()
    // A record may be wider than the screen (staff-tables.spec.ts); its height is on it.
    await expect
      .poll(async () => {
        const row = await first.boundingBox()
        return row !== null && row.y >= 0 && row.y + row.height <= 844
      })
      .toBe(true)
    const control = main(page).getByRole('search').getByLabel(field, { exact: true })
    await expect(control).toBeHidden()
    await more(page).focus()
    await page.keyboard.press('Enter')
    await expect(more(page)).toHaveAttribute('aria-expanded', 'true')
    await expect(control).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(main(page).getByRole('search').locator(':focus')).toBeVisible()
  })

  test(`${path}: the filters are all in sight from 768 px`, async ({ page }) => {
    await openStaff(page, path, 768)
    await expect(main(page).getByRole('search').getByLabel(field, { exact: true })).toBeVisible()
    await expect(more(page)).toBeHidden()
  })
}

test('a filter in use is counted, and what is typed stays when another one changes', async ({ page }) => {
  await openStaff(page, '/admin/products?status=published', 390)
  await expect(more(page)).toHaveText('Bộ lọc (1 đang dùng)')
  const search = main(page).getByLabel('Tìm sản phẩm')
  await search.fill('máy xay')
  await more(page).click()
  await main(page).getByLabel('Nhóm sản phẩm', { exact: true }).selectOption('Máy xay cà phê')
  await expect(more(page)).toHaveText('Bộ lọc (2 đang dùng)')
  await expect(search).toHaveValue('máy xay')
  // The reset is pressed and gone: the focus is on the search again.
  await main(page).getByRole('button', { name: 'Xóa bộ lọc' }).click()
  await expect(more(page)).toHaveText('Bộ lọc')
  await expect(search).toBeFocused()
})

test('a period that cannot be asked for opens the filters, where it is explained', async ({ page }) => {
  await openStaff(page, '/operations/audit?from=2026-12-21&to=2026-12-20', 390)
  await expect(more(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(main(page).getByRole('alert')).toHaveText('“Từ ngày” phải trước hoặc trùng “Đến ngày”.')
})

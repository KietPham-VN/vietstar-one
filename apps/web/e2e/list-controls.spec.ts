import { check } from './a11y'
import { expect, test } from './support'

// The filters and the order of the staff lists (issues #101, #104, #107, #108): by keyboard, kept in the address, and
// laid out at 390, 1024 and 1363 px.

const noPageScroll = () => document.documentElement.scrollWidth <= window.innerWidth

test('the audit filters combine, by keyboard, and stay in the address', async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 1363, height: 936 })
  await page.goto('/admin/audit')
  const table = page.getByRole('table', { name: 'Nhật ký kiểm tra' })
  await expect(table).toBeVisible()

  // The action is found without its accents and chosen with the keyboard; the focus stays on the field.
  const action = page.getByRole('textbox', { name: 'Hành động' })
  await action.focus()
  await page.keyboard.type('dang nhap thanh cong')
  await expect(page.getByTitle('Đăng nhập thành công', { exact: true })).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/action=identity\.login\.succeeded/)
  await expect(action).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: 'bản ghi trên trang này' })).toBeVisible()
  await expect(table.getByRole('row').nth(2)).toContainText('Đăng nhập thành công')

  await page.keyboard.type('khong co gi')
  await expect(page.getByText('Không có hành động phù hợp')).toBeVisible()
  await page.keyboard.press('Escape')

  await page.getByLabel('Thực hiện bởi').selectOption('Hệ thống')
  await expect(page.getByText('Không có bản ghi nào.')).toBeVisible()
  await page.goBack()
  await expect(table.getByRole('row').nth(2)).toContainText('Đăng nhập thành công')
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click()
  await expect(page).toHaveURL(/\/admin\/audit$/)
  await expect(page.getByLabel('Từ khóa')).toBeFocused()
})

test('a reversed period is explained and the operations filters fit every width', async ({ adminPage: page }) => {
  await page.goto('/operations/audit?from=2026-12-21&to=2026-12-20')
  await expect(page.getByRole('alert')).toHaveText('“Từ ngày” phải trước hoặc trùng “Đến ngày”.')
  await expect(page.getByRole('table')).toHaveCount(0)
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click()
  await expect(page.getByRole('table', { name: 'Nhật ký vận hành' })).toBeVisible()
  for (const width of [1363, 1024, 390]) {
    await page.setViewportSize({ width, height: 936 })
    expect(await page.evaluate(noPageScroll)).toBe(true)
    // The two days are one group: side by side where there is room for both.
    const from = await page.getByLabel('Từ ngày').boundingBox()
    const to = await page.getByLabel('Đến ngày').boundingBox()
    if (width > 390) expect(to?.y).toBe(from?.y)
    await check(page, `operations-audit-${String(width)}`)
  }
  const action = page.getByRole('textbox', { name: 'Hành động' })
  await action.focus()
  await page.keyboard.type('nhap kho')
  await expect(page.locator('nz-option-item')).toHaveText(['Nhập kho'])
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/action=operations\.stock\.received/)
})

test('users are ordered from the headers or the bar, and the order stays with the filters', async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 1363, height: 936 })
  await page.goto('/admin/users')
  const header = page.getByRole('columnheader', { name: 'Ngày tạo' })
  await header.getByRole('button').focus()
  await page.keyboard.press('Enter')
  await expect(header).toHaveAttribute('aria-sort', 'ascending')
  // The table was rendered anew, and the focus is on the same header.
  await page.keyboard.press('Space')
  await expect(header).toHaveAttribute('aria-sort', 'descending')
  await expect(page).toHaveURL(/sort=-created_at/)
  // A reset that appears moves none of the filters.
  const search = page.getByLabel('Tìm người dùng')
  const before = await search.boundingBox()
  await page
    .locator('nz-select')
    .filter({ has: page.locator('#users-status') })
    .click()
  await page.getByTitle('Đang hoạt động', { exact: true }).click()
  await expect(page).toHaveURL(/status=active/)
  await expect(page).toHaveURL(/sort=-created_at/)
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toBeVisible()
  expect(await search.boundingBox()).toEqual(before)
  await check(page, 'users-sorted-1363')

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('Sắp xếp theo').selectOption('Tên hiển thị')
  await expect(page).toHaveURL(/sort=display_name/)
  await page.getByRole('button', { name: 'Chiều sắp xếp: Tăng dần' }).click()
  await expect(page).toHaveURL(/sort=-display_name/)
  await check(page, 'users-sorted-390')
  await page.goBack()
  await expect(page.getByRole('button', { name: 'Chiều sắp xếp: Tăng dần' })).toBeVisible()
  await page.getByRole('button', { name: 'Về thứ tự mặc định' }).click()
  await expect(page).not.toHaveURL(/sort=/)
})

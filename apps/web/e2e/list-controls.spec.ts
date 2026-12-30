import type { Page } from '@playwright/test'
import { check } from './a11y'
import { ADMIN_STATE, expect, test } from './support'

// The filters and the order of the staff lists (issues #101, #104, #107, #108): by keyboard, kept in the address, and
// laid out at 390, 1024 and 1363 px.

const noPageScroll = () => document.documentElement.scrollWidth <= window.innerWidth

test('the audit filters combine, by keyboard, and stay in the address', async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 1363, height: 936 })
  await page.goto('/admin/audit')
  const table = page.getByRole('table', { name: 'Nhật ký kiểm tra' })
  await expect(table).toBeVisible()

  // The action is found without its accents and chosen with the keyboard; the focus stays on the field.
  const action = page.getByRole('combobox', { name: 'Hành động' })
  await action.focus()
  await page.keyboard.type('dang nhap thanh cong')
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['Đăng nhập thành công'])
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/action=identity\.login\.succeeded/)
  await expect(action).toBeFocused()
  await expect(page.getByRole('status').filter({ hasText: 'bản ghi trên trang này' })).toBeVisible()
  await expect(table.getByRole('row').nth(2)).toContainText('Đăng nhập thành công')

  await page.keyboard.type('khong co gi')
  await expect(page.getByRole('status').filter({ hasText: 'Không có hành động phù hợp' })).toBeAttached()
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
    // On a phone the filters wait behind a button; the period to correct opened them, and they stay open.
    if (width === 390) await expect(page.getByRole('button', { name: 'Bộ lọc', exact: true })).toHaveAttribute('aria-expanded', 'true')
    expect(await page.evaluate(noPageScroll)).toBe(true)
    // The two days are one group: side by side where there is room for both.
    const from = await page.getByLabel('Từ ngày').boundingBox()
    const to = await page.getByLabel('Đến ngày').boundingBox()
    if (width > 390) expect(to?.y).toBe(from?.y)
    await check(page, `operations-audit-${String(width)}`)
  }
  const action = page.getByRole('combobox', { name: 'Hành động' })
  await action.focus()
  await page.keyboard.type('nhap kho')
  await expect(action).toHaveValue('nhap kho')
  await expect(page.getByRole('listbox').getByRole('option')).toHaveText(['Nhập kho'])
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
  // The headers stayed while the rows loaded, and the focus is on the same one.
  await page.keyboard.press('Space')
  await expect(header).toHaveAttribute('aria-sort', 'descending')
  await expect(page).toHaveURL(/sort=-created_at/)
  // A reset that appears moves none of the filters.
  const search = page.getByLabel('Tìm người dùng')
  const before = await search.boundingBox()
  await page.getByRole('combobox', { name: 'Trạng thái' }).selectOption('Đang hoạt động')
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

/** What the accessibility tree says of the searchable select: the option a screen reader reads, and whether it shows. */
async function expectActive(page: Page, name: string) {
  // The attribute follows the key at the next rendering, so wait for it to name the option instead of reading it once.
  const option = page.getByRole('listbox', { name: 'Hành động' }).getByRole('option', { name, exact: true })
  const id = await option.getAttribute('id')
  expect(id).toBeTruthy()
  await expect(page.getByRole('combobox', { name: 'Hành động' })).toHaveAttribute('aria-activedescendant', id ?? '')
  const active = page.locator(`[id="${id ?? ''}"]`)
  await expect(active).toHaveRole('option')
  await expect(active).toBeInViewport({ ratio: 1 })
}

for (const width of [1363, 1024, 390]) {
  test(`the searchable select is a combobox with a listbox at ${String(width)} px`, async ({ adminPage: page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/operations/audit')
    if (width === 390) await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click()
    const action = page.getByRole('combobox', { name: 'Hành động' })
    await expect(action).toHaveAttribute('aria-expanded', 'false')
    await action.focus()
    await page.keyboard.press('ArrowDown')
    await expect(action).toHaveAttribute('aria-expanded', 'true')
    const list = page.getByRole('listbox', { name: 'Hành động' })
    await expect(list.getByRole('group', { name: 'Chi nhánh và bàn' })).toBeVisible()
    await expect(list.getByRole('option', { selected: true })).toHaveText('Tất cả')
    await expectActive(page, 'Tất cả')
    // Around the end to the last option, which scrolls into view, and back.
    await page.keyboard.press('ArrowUp')
    await expectActive(page, 'Thu tiền mặt')
    expect(await page.evaluate(noPageScroll)).toBe(true)
    await check(page, `search-select-${String(width)}`)
    await page.keyboard.press('ArrowDown')
    await expectActive(page, 'Tất cả')

    await page.keyboard.press('Escape')
    await expect(list).toHaveCount(0)
    await expect(action).toBeFocused()
    await expect(action).toHaveValue('Tất cả')
    // Tab leaves without choosing.
    await page.keyboard.type('nhap kho')
    await page.keyboard.press('Tab')
    await expect(list).toHaveCount(0)
    await expect(action).not.toBeFocused()
    await expect(action).toHaveValue('Tất cả')
    expect(page.url()).not.toContain('action=')

    await action.click()
    await list.getByRole('option', { name: 'Tạo món', exact: true }).click()
    await expect(page).toHaveURL(/action=operations\.menu_item\.created/)
    await expect(action).toBeFocused()
  })
}

test('the audit shows the same times and days in every device time zone', async ({ browser }) => {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date())
  const shown: string[][] = []
  for (const timezoneId of ['Asia/Ho_Chi_Minh', 'UTC', 'America/Los_Angeles']) {
    const context = await browser.newContext({ storageState: ADMIN_STATE, timezoneId, locale: 'vi-VN' })
    const page = await context.newPage()
    await page.goto(`/admin/audit?action=identity.admin.bootstrapped`)
    await expect(page.getByText('theo giờ Việt Nam (UTC+07:00)')).toBeVisible()
    const times = page.getByRole('table', { name: 'Nhật ký kiểm tra' }).locator('vs-date-time')
    await expect(times.first()).toBeVisible()
    shown.push(await times.allTextContents())
    // Every record of a business day is shown with that day.
    await page.goto(`/admin/audit?from=${day}&to=${day}&action=identity.login.succeeded`)
    await expect(times.first()).toBeVisible()
    const [year, month, date] = day.split('-')
    for (const text of await times.allTextContents()) expect(text).toContain(`${String(date)}/${String(month)}/${String(year)}`)
    await context.close()
  }
  expect(shown[1]).toEqual(shown[0])
  expect(shown[2]).toEqual(shown[0])
})

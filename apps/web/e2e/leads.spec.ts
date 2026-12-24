import { randomUUID } from 'node:crypto'
import { check } from './a11y'
import { expect, test } from './support'

// A visitor leaves a number on the website; staff open it in Zalo, record the result and erase the request. Not
// tagged @website: it writes data. It sends one request per run (the form allows five per address every ten minutes).

test('a visitor’s request reaches staff, who mark and erase it', async ({ adminPage: page, browser }) => {
  const name = `Khách thử ${randomUUID().slice(0, 8)}`
  const digits = `09${String(Date.now()).slice(-8)}`

  const visitorContext = await browser.newContext({ locale: 'vi-VN' })
  const visitor = await visitorContext.newPage()
  await visitor.goto('/contact')
  // Text typed before the page hydrates is lost, so wait for that as a visitor's reading time does.
  await expect(visitor.locator('vs-root[ngh]')).toHaveCount(0)
  const form = visitor.getByRole('form', { name: 'Để lại số điện thoại' })
  await form.getByLabel('Họ tên', { exact: true }).fill(name)
  await form.getByLabel('Số điện thoại', { exact: true }).fill(`${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`)
  await form.getByLabel('Nhu cầu của bạn', { exact: true }).fill('Cần tư vấn máy pha hai group')
  await form.getByRole('checkbox').check()
  await form.getByRole('button', { name: 'Gửi yêu cầu' }).click()
  await expect(form.getByRole('status')).toHaveText('Vietstar đã nhận yêu cầu và sẽ liên hệ với bạn sớm.')
  await expect(form.getByLabel('Họ tên', { exact: true })).toHaveValue('')
  await visitorContext.close()

  await page.goto('/admin/leads?contacted=no')
  const table = page.getByRole('table', { name: 'Khách để lại số' })
  const row = table.getByRole('row').filter({ hasText: name })
  await expect(row).toContainText(digits)
  await expect(row).toContainText('Trang liên hệ')
  await expect(row.getByRole('link', { name: `Mở Zalo của ${name} (mở trong thẻ mới)` })).toHaveAttribute(
    'href',
    `https://zalo.me/${digits}`,
  )

  await expect(row.getByRole('link', { name: `Gọi ${name}: ${digits}` })).toHaveAttribute('href', `tel:${digits}`)

  const zalo = row.getByRole('combobox', { name: `Zalo của ${name}` })
  await expect(zalo.getByRole('option', { selected: true })).toHaveText('Chưa kiểm tra')
  await zalo.selectOption('Tìm thấy')
  await expect(page.getByRole('status').filter({ hasText: `Đã lưu thông tin của ${name}.` })).toBeAttached()
  await expect(zalo.getByRole('option', { selected: true })).toHaveText('Tìm thấy')
  // Every action fits beside the open navigation, and a phone gets stacked cards.
  await page.setViewportSize({ width: 1363, height: 936 })
  expect(await table.evaluate((element) => element.scrollWidth <= (element.closest('.ant-table')?.clientWidth ?? 0))).toBe(true)
  await check(page, 'leads-1363')
  await page.setViewportSize({ width: 390, height: 844 })
  const card = page.getByRole('list', { name: 'Khách để lại số' }).getByRole('listitem').filter({ hasText: name })
  await expect(card.getByRole('combobox', { name: `Zalo của ${name}` }).getByRole('option', { selected: true })).toHaveText('Tìm thấy')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await check(page, 'leads-390')
  await page.setViewportSize({ width: 1363, height: 936 })
  await row.getByRole('checkbox', { name: `Đã liên hệ: ${name}` }).click()
  // The list shows only leads not yet contacted.
  await expect(row).toHaveCount(0)

  await page.goto('/admin/leads?contacted=yes&zalo=found')
  await expect(row.getByRole('checkbox', { name: `Đã liên hệ: ${name}` })).toBeChecked()
  await row.getByText('Chi tiết').click()
  await expect(row).toContainText('Tự động xóa lúc')
  await row.getByRole('button', { name: `Xóa thông tin của ${name}` }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Xóa thông tin khách?' })
  await dialog.getByLabel('Lý do', { exact: true }).selectOption({ label: 'Khách rút lại đồng ý' })
  await dialog.getByRole('button', { name: 'Xóa', exact: true }).click()
  await expect(page.getByText('Đã xóa thông tin khách.')).toBeVisible()
  await expect(row).toHaveCount(0)
})

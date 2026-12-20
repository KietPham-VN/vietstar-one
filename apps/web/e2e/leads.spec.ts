import { randomUUID } from 'node:crypto'
import { expect, test } from './support'

// A visitor leaves a number on the website; staff open it in Zalo, record the result and erase the request. Not
// tagged @website: it writes data. It sends one request per run (the form allows five per address every ten minutes).

test('a visitor’s request reaches staff, who mark and erase it', async ({ adminPage: page, browser }) => {
  const name = `Khách thử ${randomUUID().slice(0, 8)}`
  const digits = `09${String(Date.now()).slice(-8)}`

  const visitorContext = await browser.newContext({ locale: 'vi-VN' })
  const visitor = await visitorContext.newPage()
  await visitor.goto('/contact')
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
  await expect(row).toContainText('Chưa kiểm tra')
  await expect(row.getByRole('link', { name: `Mở Zalo của ${name} (mở trong thẻ mới)` })).toHaveAttribute(
    'href',
    `https://zalo.me/${digits}`,
  )

  await row.getByRole('button', { name: `Có Zalo: ${name}`, exact: true }).click()
  await expect(row).toContainText('Tìm thấy')
  await expect(row.getByRole('button', { name: `Có Zalo: ${name}`, exact: true })).toHaveAttribute('aria-pressed', 'true')
  await row.getByRole('button', { name: `Đánh dấu đã liên hệ: ${name}` }).click()
  // The list shows only leads not yet contacted.
  await expect(row).toHaveCount(0)

  await page.goto('/admin/leads?contacted=yes&zalo=found')
  await expect(row).toContainText('Đã liên hệ')
  await row.getByRole('button', { name: `Xóa thông tin của ${name}` }).click()
  const dialog = page.getByRole('alertdialog', { name: 'Xóa thông tin khách?' })
  await dialog.getByLabel('Lý do', { exact: true }).selectOption({ label: 'Khách rút lại đồng ý' })
  await dialog.getByRole('button', { name: 'Xóa', exact: true }).click()
  await expect(page.getByText('Đã xóa thông tin khách.')).toBeVisible()
  await expect(row).toHaveCount(0)
})

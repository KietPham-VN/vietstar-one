import { randomUUID } from 'node:crypto'
import type { Locator, Page } from '@playwright/test'
import { LeadService } from '@vietstar/api-client/catalog/leads'
import { ScopeKind } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { P } from '../src/app/core/identity/permissions'
import { check } from './a11y'
import { holdCalls, holdRpc } from './held-rpc'
import { expect, test } from './support'
import { LEADS } from './synthetic-answers'

// A visitor leaves a number on the website; staff open it in Zalo, record the result and erase the request. Not
// tagged @website: it writes data. It sends one request per run (the form allows five per address every ten minutes).

/** The one link of a lead, named after the number it shows. */
async function phoneLink(lead: Locator, phone: string, name: string): Promise<Locator> {
  const link = lead.getByRole('link')
  await expect(link).toHaveText(phone)
  await expect(link).toHaveAccessibleName(`${phone}, mở Zalo của ${name} (mở trong thẻ mới)`)
  await expect(link).toHaveAttribute('href', `https://zalo.me/${phone}`)
  return link
}

/** Presses Enter on the focused number and returns the address of the tab it opens, which gets an empty page: Zalo is never asked. */
async function openedByEnter(page: Page): Promise<string> {
  const zalo = 'https://zalo.me/**'
  await page.context().route(zalo, (route) => route.fulfill({ contentType: 'text/html', body: '<title>Zalo</title>' }))
  const opened = page.context().waitForEvent('page')
  await page.keyboard.press('Enter')
  const tab = await opened
  await tab.waitForURL(zalo)
  const address = tab.url()
  await tab.close()
  await page.context().unroute(zalo)
  return address
}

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
  await expect(row).toContainText('Trang liên hệ')
  await (await phoneLink(row, digits, name)).focus()
  expect(await openedByEnter(page)).toBe(`https://zalo.me/${digits}`)

  // Opening Zalo recorded nothing, on the server either.
  await page.reload()
  const zalo = row.getByRole('combobox', { name: `Zalo của ${name}` })
  await expect(zalo.getByRole('option', { selected: true })).toHaveText('Chưa kiểm tra')
  await expect(row.getByRole('checkbox', { name: `Đã liên hệ: ${name}` })).not.toBeChecked()
  await zalo.selectOption('Tìm thấy')
  await expect(page.getByRole('status').filter({ hasText: `Đã lưu thông tin của ${name}.` })).toBeAttached()
  await expect(zalo.getByRole('option', { selected: true })).toHaveText('Tìm thấy')
  // Every action fits beside the open navigation, and a phone gets stacked cards.
  await page.setViewportSize({ width: 1363, height: 936 })
  expect(await table.evaluate((element) => element.scrollWidth <= (element.closest('.ant-table')?.clientWidth ?? 0))).toBe(true)
  await check(page, 'leads-1363')
  await page.setViewportSize({ width: 390, height: 844 })
  const card = page.getByRole('list', { name: 'Khách để lại số' }).getByRole('listitem').filter({ hasText: name })
  await phoneLink(card, digits, name)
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

for (const { who, codes, next } of [
  { who: 'may only read', codes: [P.leadsRead], next: 'summary' },
  { who: 'record the results', codes: [P.leadsRead, P.leadsManage], next: 'select' },
]) {
  test(`staff who ${who} open the number of the row they see, with the keyboard`, async ({ adminPage: page }) => {
    const permissions = codes.map((code) => ({ code, scope: { kind: ScopeKind.GLOBAL } }))
    const user = { id: 'u-1', username: 'nhanvien.mau', displayName: 'Nhân viên Mẫu', version: 1n }
    const session = await holdRpc(page, AuthService.method.getCurrentUser, { user, permissions })
    session.release()
    const lists = await holdCalls(page, LeadService.method.listLeads)
    const saves = await holdCalls(page, LeadService.method.updateLead)
    // Customers of one name in every answer: only the number tells them apart.
    const name = 'Khách trùng tên'
    let answered = 0
    const answer = async (phones: readonly [string, string], nextPageToken = '') => {
      await expect.poll(() => lists.length).toBe(answered + 1)
      const leads = phones.map((phone, index) => ({ ...LEADS.leads[index], id: `l-${phone}`, name, phone }))
      await lists[answered]?.answer({ leads, nextPageToken })
      answered += 1
    }
    for (const width of [390, 1279, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      const rows = page.locator(width < 1280 ? 'vs-leads-page ul > li' : 'vs-leads-page tbody > tr')
      const shows = async (phones: readonly [string, string]) => {
        await expect(rows).toHaveCount(2)
        await phoneLink(rows.nth(1), phones[1], name)
        return phoneLink(rows.first(), phones[0], name)
      }
      await page.goto('/admin/leads')
      await answer(['0900000001', '0900000002'], 'two')
      await shows(['0900000001', '0900000002'])
      if (width === 390) await page.getByRole('button', { name: 'Bộ lọc', exact: true }).click()
      await page.getByLabel('Liên hệ', { exact: true }).selectOption('no')
      await answer(['0900000003', '0900000004'], 'two')
      await shows(['0900000003', '0900000004'])
      await page.getByRole('button', { name: 'Sau', exact: true }).click()
      await answer(['0900000005', '0900000006'])
      const number = await shows(['0900000005', '0900000006'])

      await page.getByRole('button', { name: 'Xóa bộ lọc' }).focus()
      await page.keyboard.press('Tab')
      await expect(number).toBeFocused()
      expect(await openedByEnter(page)).toBe('https://zalo.me/0900000005')
      // The number is one stop: the next one is the row's next control.
      await page.keyboard.press('Tab')
      await expect(rows.first().locator(next)).toBeFocused()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
    expect(saves).toHaveLength(0)
    expect(lists).toHaveLength(answered)
  })
}

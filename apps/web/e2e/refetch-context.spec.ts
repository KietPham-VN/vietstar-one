import { Code } from '@connectrpc/connect'
import type { Locator, Page } from '@playwright/test'
import { LeadService, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { capture, expectAccessible } from './a11y'
import { type HeldCall, holdCalls, holdRpc } from './held-rpc'
import { expect, holdSignInRedirect, test } from './support'

// What stays on screen while data loads again, and what does not (issue #118). Every answer is synthetic and given by
// the test, in the order it chooses; no command reaches the server.

const branch = (n: number) => ({
  id: `b-${String(n)}`,
  code: `E2E-${String(n)}`,
  name: `Chi nhánh thử ${String(n)}`,
  timeZone: 'Asia/Ho_Chi_Minh',
  active: true,
  version: 1n,
})
const figures = (n: number, grossSalesVnd: bigint) => ({
  figures: { branchId: `b-${String(n)}`, businessDate: '2026-12-20', grossSalesVnd },
})
const leads = (...names: string[]) => ({
  leads: names.map((name, index) => ({
    id: `l-${String(index)}`,
    name,
    phone: '0900000000',
    note: 'Máy pha hai group',
    zalo: ZaloStatus.UNCHECKED,
    version: 1n,
  })),
})
const users = (...names: string[]) => ({
  users: names.map((displayName, index) => ({ id: `u-${String(index)}`, username: `e2e-${String(index)}`, displayName })),
})

/** The `index`-th request, once the page has sent it and no other. */
async function call<T>(calls: T[], index: number): Promise<T> {
  await expect.poll(() => calls.length).toBe(index + 1)
  const found = calls[index]
  if (!found) throw new Error('no such request')
  return found
}

/** The element itself, to notice when another one takes its place. */
async function mark(locator: Locator): Promise<void> {
  await locator.evaluate((element) => {
    element.setAttribute('data-e2e-same', '')
  })
}

const updating = (page: Page) => page.getByRole('status').filter({ hasText: 'Đang cập nhật…' })
const outdated = (page: Page) => page.getByRole('alert').filter({ hasText: 'Chưa cập nhật được' })
const lead = (page: Page, name: string) => page.getByText(name, { exact: true })

/** The leads page with one lead, whose save the server refuses: the list is asked for again, `reload` being that request. */
async function refusedSave(page: Page) {
  const lists = await holdCalls(page, LeadService.method.listLeads)
  const saves = await holdCalls(page, LeadService.method.updateLead)
  await page.goto('/admin/leads')
  await (await call(lists, 0)).answer(leads('Khách cũ'))
  const zalo = page.getByLabel('Zalo của Khách cũ', { exact: true })
  await zalo.focus()
  await zalo.selectOption({ index: 1 })
  await (await call(saves, 0)).refuse(Code.Aborted)
  return { lists, saves, zalo, reload: await call(lists, 1) }
}

test('a late answer for the first branch never shows under the second', async ({ adminPage: page }) => {
  await holdRpc(page, BranchService.method.listBranches, { branches: [branch(1), branch(2)] }).then((held) => {
    held.release()
  })
  const reports = await holdCalls(page, ReportService.method.getDailyFigures)
  await page.goto('/operations/figures?branch=E2E-1&date=2026-12-20')
  const slow = await call(reports, 0)
  const choice = page.getByLabel('Chi nhánh', { exact: true })
  const gross = page.locator('[data-figure="gross-sales"]')
  await choice.focus()
  await choice.selectOption('E2E-2')
  const fast = await call(reports, 1)
  expect([slow.request.branchId, fast.request.branchId]).toEqual(['b-1', 'b-2'])
  await fast.answer(figures(2, 222_000n))
  await expect(gross).toHaveText('222.000')
  await slow.answer(figures(1, 111_000n))
  await expect(gross).toHaveText('222.000')
  await expect(choice).toBeFocused()

  // Every value the page shows from now on: none of the second branch may be among them.
  await gross.evaluate((element) => {
    const seen: string[] = []
    Object.assign(window, { seen })
    const root = element.closest('vs-figures-page')
    const note = () => seen.push(document.querySelector('[data-figure="gross-sales"]')?.textContent.trim() ?? '')
    if (root) new MutationObserver(note).observe(root, { childList: true, subtree: true, characterData: true })
  })
  await choice.selectOption('E2E-1')
  const again = await call(reports, 2)
  await expect(page.locator('vs-loading-frame')).toBeVisible()
  await expect(page.getByText('222.000')).toHaveCount(0)
  await again.answer(figures(1, 111_000n))
  await expect(gross).toHaveText('111.000')
  await expect(choice).toBeFocused()
  const seen = await page.evaluate(() => (window as unknown as { seen: string[] }).seen)
  expect(seen).not.toContain('222.000')
  expect(reports).toHaveLength(3)
})

test('another business date drops the figures of the one before it', async ({ adminPage: page }) => {
  await holdRpc(page, BranchService.method.listBranches, { branches: [branch(1)] }).then((held) => {
    held.release()
  })
  const reports = await holdCalls(page, ReportService.method.getDailyFigures)
  await page.goto('/operations/figures?branch=E2E-1&date=2026-12-20')
  await (await call(reports, 0)).answer(figures(1, 111_000n))
  await expect(page.locator('[data-figure="gross-sales"]')).toHaveText('111.000')
  await page.getByLabel('Ngày kinh doanh').fill('19/12/2026')
  await page.keyboard.press('Enter')
  const next = await call(reports, 1)
  expect(next.request.businessDate).toBe('2026-12-19')
  await expect(page.getByText('111.000')).toHaveCount(0)
  await next.refuse()
  // Failed for the new date: the old one does not come back as "outdated".
  await expect(page.getByRole('alert')).toContainText('Không thể tải dữ liệu')
  await expect(page.getByText('111.000')).toHaveCount(0)
})

test('filters changed quickly keep the list’s frame and end with the last one’s rows', async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 1363, height: 900 })
  const lists = await holdCalls(page, LeadService.method.listLeads)
  await page.goto('/admin/leads')
  await (await call(lists, 0)).answer(leads('Khách cũ'))
  await expect(lead(page, 'Khách cũ')).toBeVisible()
  const headers = page.getByRole('table', { name: 'Khách để lại số' }).locator('thead')
  await mark(headers)
  const zalo = page.getByLabel('Zalo', { exact: true })
  const before = await zalo.boundingBox()
  await zalo.focus()
  const asked: HeldCall<typeof LeadService.method.listLeads.input, typeof LeadService.method.listLeads.output>[] = []
  for (const index of [1, 2, 3]) {
    await zalo.selectOption({ index })
    asked.push(await call(lists, index))
    await expect(lead(page, 'Khách cũ')).toHaveCount(0)
    await expect(page.getByText('Không có yêu cầu phù hợp với bộ lọc')).toHaveCount(0)
  }
  expect(new Set(asked.map(({ request }) => request.zalo)).size).toBe(3)
  // The answers arrive the other way round.
  for (const [index, held] of [...asked.entries()].reverse()) await held.answer(leads(`Khách lọc ${String(index + 1)}`))
  await expect(lead(page, 'Khách lọc 3')).toBeVisible()
  await expect(page.getByText(/^Khách lọc [12]$/)).toHaveCount(0)
  await expect(headers).toHaveAttribute('data-e2e-same')
  await expect(zalo).toBeFocused()
  expect(await zalo.boundingBox()).toEqual(before)
  expect(lists).toHaveLength(4)
})

test('Back and Forward show the list of their own address', async ({ adminPage: page }) => {
  const lists = await holdCalls(page, UserService.method.listUsers)
  await page.goto('/admin/users?q=an')
  await (await call(lists, 0)).answer(users('An thử'))
  await expect(lead(page, 'An thử')).toBeVisible()
  const search = page.getByLabel('Tìm người dùng')
  await search.fill('binh')
  await search.press('Enter')
  await (await call(lists, 1)).answer(users('Bình thử'))
  await expect(lead(page, 'Bình thử')).toBeVisible()
  await expect(search).toBeFocused()

  await page.goBack()
  const back = await call(lists, 2)
  await expect(lead(page, 'Bình thử')).toHaveCount(0)
  await page.goForward()
  const forward = await call(lists, 3)
  expect([back.request.search, forward.request.search]).toEqual(['an', 'binh'])
  await forward.answer(users('Bình thử'))
  await back.answer(users('An thử'))
  await expect(lead(page, 'Bình thử')).toBeVisible()
  await expect(lead(page, 'An thử')).toHaveCount(0)
  await expect(search).toHaveValue('binh')
  expect(lists).toHaveLength(4)
})

test('a list that loads again keeps its rows, the focus and the scroll, and is marked old when that fails', async ({ adminPage: page }) => {
  for (const width of [390, 1363]) {
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    await page.setViewportSize({ width, height: 500 })
    const { lists, saves, zalo, reload } = await refusedSave(page)
    await expect(updating(page)).toBeVisible()
    await expect(lead(page, 'Khách cũ')).toBeVisible()
    await expect(zalo).toBeFocused()
    const scrolled = await page.evaluate(() => {
      window.scrollTo(0, 80)
      return window.scrollY
    })
    const place = await zalo.boundingBox()
    await expectAccessible(page, `leads updating at ${String(width)} px`)
    await capture(page, `refetch-leads-${String(width)}-updating`)
    await page.evaluate((y) => {
      window.scrollTo(0, y)
    }, scrolled)
    expect(await zalo.boundingBox()).toEqual(place)

    await reload.refuse()
    await expect(outdated(page)).toBeVisible()
    await expect(updating(page)).toHaveCount(0)
    await expect(lead(page, 'Khách cũ')).toBeVisible()
    await expect(zalo).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await expectAccessible(page, `leads outdated at ${String(width)} px`)
    await capture(page, `refetch-leads-${String(width)}-outdated`)

    const retry = outdated(page).getByRole('button', { name: 'Thử lại' })
    await retry.focus()
    await page.keyboard.press('Enter')
    const retried = await call(lists, 2)
    // Still old while it is asked for again.
    await expect(outdated(page)).toBeVisible()
    await expect(retry).toBeFocused()
    await retried.answer(leads('Khách mới'))
    await expect(lead(page, 'Khách mới')).toBeVisible()
    await expect(outdated(page)).toHaveCount(0)
    await expect(page.locator('vs-query-state')).toBeFocused()
    // The refused save was sent once: reading again never repeats it.
    expect([saves.length, lists.length]).toEqual([1, 3])
  }
})

test('a list the user may no longer read disappears', async ({ adminPage: page }) => {
  const { lists, saves, reload } = await refusedSave(page)
  await expect(lead(page, 'Khách cũ')).toBeVisible()
  await reload.refuse(Code.PermissionDenied)
  // Nor does the message about the refused save name the customer.
  await expect(page.getByText('Khách cũ')).toHaveCount(0)
  await expect(page.getByText('0900000000')).toHaveCount(0)
  await expect(outdated(page)).toHaveCount(0)
  expect([saves.length, lists.length]).toEqual([1, 2])
})

test('an ended session clears the list and leads to sign-in', async ({ adminPage: page }) => {
  await holdSignInRedirect(page)
  const { saves, reload } = await refusedSave(page)
  await expect(lead(page, 'Khách cũ')).toBeVisible()
  await reload.refuse(Code.Unauthenticated)
  await expect(page).toHaveURL(/\/login\?.*expired=true/)
  // Nor does the message about the refused save name the customer.
  await expect(page.getByText('Khách cũ')).toHaveCount(0)
  await expect(page.getByText('0900000000')).toHaveCount(0)
  expect(saves).toHaveLength(1)
})

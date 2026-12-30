import { expect, type Page } from '@playwright/test'
import { UserService } from '@vietstar/api-client/identity/users'
import { holdRpc } from '../held-rpc'
import { tableProblemsOf } from './layout'
import { openStaff, TABLE_PAGES, test } from './staff-pages'

// The tables of the staff application itself: each fits its frame or scrolls in it (issue #193). The reference gallery
// shows how a table should be built; this is where one that was built otherwise is found.

const main = (page: Page) => page.locator('#main')

for (const { path, tables } of TABLE_PAGES) {
  test(`${path}: every table can be seen whole`, async ({ page }) => {
    for (const width of [360, 390, 768, 1366]) {
      await openStaff(page, path, width)
      // Below 768 px some are cards, in a list of the same name.
      for (const name of tables) {
        const list = main(page).getByRole('list', { name, exact: true })
        await expect(main(page).getByRole('table', { name, exact: true }).or(list)).toBeVisible()
      }
      expect.soft(await tableProblemsOf(main(page)), `at ${String(width)} px`).toEqual([])
      const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect.soft(wider, `how much wider than a ${String(width)} px screen the page is`).toBe(0)
    }
  })
}

test('the keyboard scrolls a table to the action of its last column', async ({ page }) => {
  await openStaff(page, '/admin/products', 360)
  const action = main(page).getByRole('link', { name: 'Chi tiết Máy xay G64' })
  await expect(action).not.toBeInViewport()
  const region = main(page).getByRole('region', { name: 'Sản phẩm' })
  await region.focus()
  for (let step = 0; step < 40; step++) await page.keyboard.press('ArrowRight')
  await expect(action).toBeInViewport({ ratio: 1 })
})

test('the message of an empty table stays in sight while its headers scroll', async ({ page }) => {
  const none = await holdRpc(page, UserService.method.listUsers, {})
  none.release()
  await openStaff(page, '/admin/users', 360)
  const message = main(page).getByText('Không tìm thấy người dùng nào.')
  await expect(message).toBeInViewport({ ratio: 1 })
  await main(page)
    .getByRole('region', { name: 'Người dùng' })
    .evaluate((region) => {
      region.scrollLeft = region.scrollWidth
    })
  await expect(main(page).getByRole('columnheader').last()).toBeInViewport()
  await expect(message).toBeInViewport({ ratio: 1 })
})

test('a cut table, one only a mouse can scroll and one with a word a line are found', async ({ page }) => {
  await openStaff(page, '/admin/products', 390)
  const problemsOf = async (frame: string, width: string, text: string) => {
    await main(page).evaluate((element, html) => {
      element.innerHTML = html
    }, `<div style="width: 300px; ${frame}"><table style="width: ${width}"><caption>Món</caption><tr><td>${text}</td></tr></table></div>`)
    return tableProblemsOf(main(page))
  }
  expect(await problemsOf('overflow: hidden', '280px', 'Cà phê sữa đá')).toEqual([])
  expect(await problemsOf('overflow: hidden', '500px', 'Cà phê sữa đá')).toEqual([
    'the table "Món" is 200 px wider than its frame and cannot be scrolled',
  ])
  expect(await problemsOf('overflow-x: auto', '500px', 'Cà phê sữa đá')).toEqual(['the table "Món" cannot be scrolled with the keyboard'])
  expect(await problemsOf('overflow: hidden', '30px', 'Cà phê sữa đá')).toEqual([
    'the table "Món" squeezes "Cà phê sữa đá" to hardly a word a line',
  ])
})

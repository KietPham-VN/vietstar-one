import { expect, type Locator, type Page } from '@playwright/test'
import { LONG_PRODUCT, openStaff, test } from './staff-pages'

// Rows of the staff pages whose parts were squeezed or fell apart: names as long as the server takes, and phones.

const main = (page: Page) => page.locator('#main')
const boxOf = async (part: Locator) => {
  const box = await part.boundingBox()
  if (!box) throw new Error('not drawn')
  return box
}
const middleOf = async (part: Locator) => {
  const { y, height } = await boxOf(part)
  return y + height / 2
}

test('a product name of 100 characters leaves every column in sight and is there in full (#208)', async ({ page }) => {
  await openStaff(page, '/admin/products', 1366)
  const table = main(page).getByRole('table', { name: 'Sản phẩm' })
  for (const header of await table.getByRole('columnheader').all()) await expect(header).toBeInViewport({ ratio: 1 })
  await expect(main(page).getByRole('region', { name: 'Sản phẩm' })).toHaveCount(0)
  const name = table.getByRole('link', { name: LONG_PRODUCT, exact: true })
  expect(await name.evaluate((link) => [link.scrollWidth <= link.clientWidth, link.scrollHeight <= link.clientHeight])).toEqual([
    true,
    true,
  ])
  // On one line, as before.
  expect((await boxOf(table.getByRole('link', { name: 'Máy xay G64', exact: true }))).height).toBeLessThan(24)
})

test('the size of a photo is on one line and its buttons are beside it at 360 px (#226)', async ({ page }) => {
  await openStaff(page, '/admin/products/p-1', 360)
  await main(page).getByRole('tab', { name: 'Ảnh (2)' }).click()
  const photos = main(page).locator('vs-product-photos li')
  await expect(photos).toHaveCount(2)
  const size = photos.first().getByText('1200 × 900 px')
  // The lines of the text: the element itself is one box, however many lines are in it.
  const lines = await size.evaluate((element) => {
    const text = document.createRange()
    text.selectNodeContents(element)
    return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size
  })
  expect(lines).toBe(1)
  const picture = await boxOf(photos.first().getByRole('img'))
  const remove = await boxOf(photos.first().getByRole('button', { name: 'Xóa ảnh 1' }))
  expect(remove.y).toBeGreaterThanOrEqual(picture.y)
  expect(remove.y + remove.height).toBeLessThanOrEqual(picture.y + picture.height)
})

test('the button that removes an ingredient is beside it at 360 px (#226)', async ({ page }) => {
  await openStaff(page, '/operations/recipes/v-1', 360)
  const line = main(page).getByRole('group', { name: 'Dòng 2' })
  const remove = await middleOf(line.getByRole('button', { name: 'Bỏ dòng 2' }))
  expect(Math.abs(remove - (await middleOf(line.getByLabel('Nguyên liệu 2'))))).toBeLessThanOrEqual(1)
})

test('the initials and the warning icon keep their size at 360 px (#226)', async ({ page }) => {
  await openStaff(page, '/admin/users/u-1', 360)
  const { width, height } = await boxOf(main(page).locator('vs-user-header').getByText('KQ', { exact: true }))
  expect([width, height]).toEqual([44, 44])
  await openStaff(page, '/sessions', 360)
  const icon = await boxOf(main(page).locator('section', { hasText: 'Đăng xuất khỏi mọi thiết bị' }).locator('svg').first())
  expect([icon.width, icon.height]).toEqual([16, 16])
})

test('the sizes of an item are one group without a line between them, and one page has no footer (#228)', async ({ page }) => {
  await openStaff(page, '/operations/menu', 1366)
  const category = main(page).getByRole('table', { name: 'Cà phê truyền thống' })
  const lines = await category.locator('tbody tr').evaluateAll((rows) =>
    rows.map((row) => {
      const [name] = row.children
      return [name?.textContent.trim() !== '', name ? getComputedStyle(name).borderBottomWidth : '']
    }),
  )
  expect(lines.slice(0, 4)).toEqual([
    [true, '0px'],
    [false, '1px'],
    [true, '0px'],
    [false, '1px'],
  ])
  await expect(main(page).getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0)
})

test('"Xem thêm" is there exactly where two lines hide a part of the note (#233)', async ({ page }) => {
  const seen = new Set<boolean | string>()
  await openStaff(page, '/admin/leads', 360)
  for (const width of [360, 390, 768, 1024, 1280, 1366, 1920]) {
    await page.setViewportSize({ width, height: 844 })
    // Text and button in one look, until they agree: at 1280 px the cards give way to a table with notes of another width.
    const look = () =>
      main(page)
        .locator('vs-lead-note')
        .evaluateAll((notes) =>
          notes.map((note) => {
            const text = note.querySelector('p')
            return { cut: text ? text.scrollHeight > text.clientHeight + 1 : 'no text', button: note.querySelector('button') !== null }
          }),
        )
    await expect(
      async () => {
        const notes = await look()
        expect(notes).toHaveLength(3)
        expect(notes.map(({ button }) => button)).toEqual(notes.map(({ cut }) => cut))
      },
      `at ${String(width)} px`,
    ).toPass()
    for (const { cut } of await look()) seen.add(cut)
  }
  expect(seen).toEqual(new Set([true, false]))
})

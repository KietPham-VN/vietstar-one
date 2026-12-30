import { expect, type Locator, type Page } from '@playwright/test'
import { LONG_PRODUCT, openStaff, test } from './staff-pages'

// Rows of the staff pages whose parts were squeezed or fell apart: names as long as the server takes, and phones.

const main = (page: Page) => page.locator('#main')
const boxOf = async (part: Locator) => {
  const box = await part.boundingBox()
  if (!box) throw new Error('not drawn')
  return box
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

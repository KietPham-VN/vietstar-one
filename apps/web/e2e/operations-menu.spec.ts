import type { Locator, Page } from '@playwright/test'
import { check } from './a11y'
import { expect, pageTo, publishRecipe, test } from './support'

// The 06.3 demonstration S3 through the production screens: the company menu with sizes and a modifier group, the
// branch menu with its own price and sold-out marks, and a takeaway sale with a topping at the POS, paid in cash and
// prepared. Selling needs a recipe for every size (BR-POS-015), so the item gets ingredients, recipes (the cup for
// takeaway only) and stock as in the 06.1 demonstration. Every name carries a run suffix, so the spec runs on a stack
// that already holds data.

const suffix = Math.random().toString(36).slice(2, 7).toUpperCase()
const CODE = `M${suffix}`
const CATEGORY = `Trà sữa ${suffix}`
const ITEM = `Trà sữa trân châu ${suffix}`
const TOPPING = `Topping ${suffix}`
const PEARL = `Trân châu ${suffix}`
const JELLY = `Thạch ${suffix}`
const TEA = `Trà đen ${suffix}`
const CUPS = `Ly giấy ${suffix}`

/** The row of the item's `size` in a table with the size in a cell of its own (the recipes). */
function sizeRow(page: Page, size: string, scope: Page | Locator = page) {
  return scope
    .getByRole('row')
    .filter({ hasText: ITEM })
    .filter({ has: page.getByRole('cell', { name: size, exact: true }) })
}

test.describe.configure({ mode: 'serial' })

test('the 06.3 demonstration runs through the menu, the branch menu and the POS', async ({ adminPage: page }) => {
  test.setTimeout(360_000)

  // 1. A branch, a category and an item with sizes M at 35.000 and L at 42.000.
  await page.goto('/operations/branches/new')
  await page.getByLabel('Mã chi nhánh').fill(CODE)
  await page.getByLabel('Tên chi nhánh').fill(`Chi nhánh thực đơn ${suffix}`)
  await page.getByLabel('Địa chỉ').fill('12 Nguyễn Huệ, Quận 1, TP. Hồ Chí Minh')
  await page.getByRole('button', { name: 'Tạo chi nhánh' }).click()
  await expect(page).toHaveURL(new RegExp(`/operations/branches/${CODE}$`))

  await page.goto('/operations/menu')
  await page.getByRole('button', { name: 'Thêm danh mục' }).click()
  const categoryDialog = page.getByRole('dialog', { name: 'Thêm danh mục' })
  await categoryDialog.getByLabel('Tên danh mục').fill(CATEGORY)
  await check(page, 'operations-menu-category')
  await categoryDialog.getByRole('button', { name: 'Thêm danh mục' }).click()
  await expect(categoryDialog).toHaveCount(0)

  await page.getByRole('link', { name: 'Thêm món' }).click()
  await page.getByLabel('Danh mục').selectOption({ label: CATEGORY })
  await page.getByLabel('Tên món').fill(ITEM)
  await page.getByLabel('Tên cỡ 1').fill('M')
  await page.getByLabel('Giá cỡ 1 (VND)').fill('35.000')
  await page.getByLabel('Tên cỡ 2').fill('L')
  await page.getByLabel('Giá cỡ 2 (VND)').fill('42.000')
  await page.getByRole('button', { name: 'Thêm món' }).click()
  await expect(page.getByText('Đã thêm món vào thực đơn.')).toBeVisible()
  await expect(page).toHaveURL(/\/operations\/menu$/)

  // 2. A modifier group "Topping" taking 0 to 2, with two priced toppings.
  await page.getByRole('link', { name: 'Thêm nhóm tùy chọn' }).click()
  await expect(page).toHaveURL(/\/operations\/menu\/modifier-groups\/new$/)
  await page.getByLabel('Tên nhóm').fill(TOPPING)
  await page.getByLabel('Chọn tối thiểu').fill('0')
  await page.getByLabel('Chọn tối đa').fill('2')
  await page.getByLabel('Tên tùy chọn 1').fill(PEARL)
  await page.getByLabel('Giá tùy chọn 1 (VND)').fill('5.000')
  await page.getByRole('button', { name: 'Thêm tùy chọn' }).click()
  await page.getByLabel('Tên tùy chọn 2').fill(JELLY)
  await page.getByLabel('Giá tùy chọn 2 (VND)').fill('6.000')
  await check(page, 'operations-modifier-group')
  await page.getByRole('button', { name: 'Thêm nhóm', exact: true }).click()
  await expect(page.getByText('Đã thêm nhóm tùy chọn.')).toBeVisible()
  await expect(page).toHaveURL(/\/operations\/menu$/)
  // The groups panel pages by name, so on a stack with earlier runs the new group may be on a later page: it is
  // checked where the item offers it, and its limits at the POS.

  // 3. The category is stopped, then sold again; nothing is deleted.
  const category = page.getByRole('region', { name: CATEGORY, exact: true })
  await page.getByRole('button', { name: `Ngừng bán danh mục ${CATEGORY}` }).click()
  await page
    .getByRole('alertdialog', { name: `Ngừng bán danh mục ${CATEGORY}?` })
    .getByRole('button', { name: 'Ngừng bán' })
    .click()
  await expect(page.getByText('Đã ngừng bán danh mục.')).toBeVisible()
  await expect(category.getByText('Ngừng bán', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: `Bán lại danh mục ${CATEGORY}` }).click()
  await page
    .getByRole('alertdialog', { name: `Bán lại danh mục ${CATEGORY}?` })
    .getByRole('button', { name: 'Bán lại' })
    .click()
  await expect(page.getByText('Đã bán lại danh mục.')).toBeVisible()
  await expect(page.getByRole('button', { name: `Ngừng bán danh mục ${CATEGORY}` })).toBeVisible()
  await check(page, 'operations-menu-modifier-groups')

  // 4. On the item's page: the group is attached, then L's default price changes to 43.000.
  await page.getByRole('link', { name: ITEM, exact: true }).click()
  await expect(page).toHaveURL(/\/operations\/menu\/items\/(?!new$)[^/]+$/)
  await page.getByLabel('Nhóm tùy chọn để thêm').selectOption({ label: TOPPING })
  await page.getByRole('button', { name: 'Thêm nhóm', exact: true }).click()
  await page.getByRole('button', { name: 'Lưu nhóm tùy chọn' }).click()
  await expect(page.getByText('Đã lưu nhóm tùy chọn của món.')).toBeVisible()
  await expect(page.getByRole('list', { name: 'Nhóm tùy chọn của món' })).toContainText(TOPPING)
  // Both saves move the item's version: the page reads the new one before the next edit.
  await page.reload()
  await expect(page.getByLabel('Giá cỡ 2 (VND)')).toHaveValue('42.000')
  await page.getByLabel('Giá cỡ 2 (VND)').fill('43.000')
  await check(page, 'operations-menu-item-edit')
  await page.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(page.getByText('Đã lưu món.')).toBeVisible()
  await expect(page.getByLabel('Giá cỡ 2 (VND)')).toHaveValue('43.000')

  // 5. Two ingredients and a recipe for each size, so the item can be listed at the branch.
  await page.goto('/operations/ingredients')
  for (const [name, unit] of [
    [TEA, 'Mi-li-lít (ml)'],
    [CUPS, 'Cái'],
  ] as const) {
    await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Tên nguyên liệu').fill(name)
    await dialog.getByLabel('Đơn vị cơ bản').selectOption({ label: unit })
    await dialog.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    await expect(dialog).toHaveCount(0)
    await pageTo(page, page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) }))
  }

  for (const [size, tea] of [
    ['M', '200'],
    ['L', '300'],
  ] as const) {
    await page.goto('/operations/recipes')
    const items = page.locator('vs-panel').filter({ has: page.getByRole('heading', { name: 'Món', exact: true }) })
    const recipe = sizeRow(page, size, items)
    await pageTo(items, recipe)
    await recipe.getByRole('link', { name: ITEM, exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Ban hành phiên bản mới' })).toBeVisible()
    for (const [i, [ingredient, quantity, unit]] of (
      [
        [TEA, tea, 'ml'],
        [CUPS, '1', 'cái'],
      ] as const
    ).entries()) {
      if (i > 0) await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
      await page.getByLabel(`Nguyên liệu ${i + 1}`).selectOption({ label: ingredient })
      await page.getByLabel(`Định lượng ${i + 1}`).fill(quantity)
      await page.getByLabel(`Đơn vị ${i + 1}`).selectOption({ label: unit })
    }
    // The cup is takeaway packaging (PBD-10): it is used only when the order is taken away.
    const cup = page.getByRole('group', { name: 'Dòng 2', exact: true })
    await cup.getByRole('checkbox', { name: 'Tại chỗ' }).uncheck()
    await cup.getByRole('checkbox', { name: 'Giao hàng' }).uncheck()
    await expect(cup.getByRole('checkbox', { name: 'Mang đi' })).toBeChecked()
    await publishRecipe(page, page, 'Ban hành phiên bản 1', `${CUPS}: 1 cái · Mang đi`)
    await expect(page.getByText('Đã ban hành phiên bản 1.')).toBeVisible()
  }

  await page.goto(`/operations/branches/${CODE}`)
  const itemRow = page.getByRole('row').filter({ hasText: ITEM })
  await itemRow.getByRole('button', { name: 'Bán tại chi nhánh' }).click()
  await expect(itemRow.getByText('Đang bán')).toBeVisible()

  // 6. The branch menu: M sells at 38.000 at this branch, then at its default again; the item and a topping are
  // marked sold out and back. Jelly stays sold out for the POS.
  await page.getByRole('link', { name: 'Giá và món hết hàng' }).click()
  await expect(page).toHaveURL(new RegExp(`/operations/branches/${CODE}/menu$`))
  await expect(page.getByRole('heading', { name: `Thực đơn chi nhánh ${CODE}` })).toBeVisible()
  // The item has a header row with its availability and what applies to every size, then a row per size.
  const listed = page.getByRole('table', { name: 'Món đang bán tại chi nhánh' })
  const itemHeader = listed.getByRole('row').filter({ has: page.getByRole('heading', { name: ITEM, exact: true }) })
  const sizeM = listed.getByRole('row').filter({ has: page.getByRole('cell', { name: `${ITEM}, cỡ: M`, exact: true }) })
  await expect(itemHeader).toContainText('Áp dụng cho mọi cỡ')
  await expect(sizeM).toContainText('35.000')
  await expect(sizeM).toContainText('Theo giá mặc định')
  await check(page, 'operations-branch-menu')

  await page.getByRole('button', { name: `Đặt giá ${ITEM} M`, exact: true }).click()
  const price = page.getByRole('dialog', { name: `Giá tại chi nhánh: ${ITEM} · M` })
  await expect(price.getByText('Giá mặc định: 35.000')).toBeVisible()
  await price.getByLabel('Giá tại chi nhánh (VND)').fill('38.000')
  await check(page, 'operations-branch-price')
  await price.getByRole('button', { name: 'Lưu giá' }).click()
  await expect(page.getByText('Đã lưu giá tại chi nhánh.')).toBeVisible()
  await expect(sizeM).toContainText('38.000')
  await expect(sizeM).toContainText('Giá riêng của chi nhánh')

  await page.getByRole('button', { name: `Đặt giá ${ITEM} M`, exact: true }).click()
  await expect(price.getByLabel('Giá tại chi nhánh (VND)')).toHaveValue('38.000')
  await price.getByRole('button', { name: 'Dùng giá mặc định' }).click()
  await expect(page.getByText('Đã dùng lại giá mặc định.')).toBeVisible()
  await expect(sizeM).toContainText('Theo giá mặc định')
  await expect(sizeM).not.toContainText('38.000')

  await page.getByRole('button', { name: `Báo hết hàng ${ITEM}` }).click()
  await expect(page.getByText('Đã báo hết hàng.')).toBeVisible()
  await expect(itemHeader.getByText('Hết hàng', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: `Có hàng lại ${ITEM}` }).click()
  await expect(page.getByText('Món đã có hàng lại.')).toBeVisible()
  await expect(page.getByRole('button', { name: `Báo hết hàng ${ITEM}` })).toBeVisible()

  const toppings = page.getByRole('table', { name: 'Tùy chọn tại chi nhánh' })
  await page.getByRole('button', { name: `Báo hết hàng ${PEARL}` }).click()
  await expect(toppings.getByRole('row').filter({ hasText: PEARL })).toContainText('Hết hàng')
  await page.getByRole('button', { name: `Có hàng lại ${PEARL}` }).click()
  await expect(page.getByRole('button', { name: `Báo hết hàng ${PEARL}` })).toBeVisible()
  await page.getByRole('button', { name: `Báo hết hàng ${JELLY}` }).click()
  await expect(page.getByRole('button', { name: `Có hàng lại ${JELLY}` })).toBeVisible()
  await check(page, 'operations-branch-menu-sold-out')

  // 7. Stock for the recipes.
  for (const [ingredient, base, quantity, unit, cost] of [
    [TEA, 'ml', '2', 'l', '60.000'],
    [CUPS, 'cái', '50', 'cái', '1.500'],
  ] as const) {
    await page.goto(`/operations/stock/receive?branch=${CODE}`)
    await page.getByLabel('Nguyên liệu').selectOption({ label: `${ingredient} (${base})` })
    await page.getByLabel('Số lượng').fill(quantity)
    await page.getByLabel('Đơn vị', { exact: true }).selectOption({ label: unit })
    await page.getByLabel(`Đơn giá (VND / ${unit})`).fill(cost)
    await page.getByLabel('Số chứng từ').fill(`PN-${suffix}`)
    await page.getByRole('button', { name: 'Ghi nhận nhập kho' }).click()
    await expect(page.getByText('Đã ghi nhận nhập kho.')).toBeVisible()
  }

  // 8. The POS: open the shift, add M with pearls. Jelly is sold out and cannot be chosen; the line shows its topping
  // and the price including it, 35.000 + 5.000.
  await page.goto(`/pos/${CODE}`)
  await expect(page.getByRole('heading', { name: 'Mở ca' })).toBeVisible()
  await page.getByLabel('Tiền đầu ca (VND)').fill('200000')
  await page.getByRole('button', { name: 'Mở ca với 200.000 đ' }).click()

  await page.getByRole('button', { name: `${ITEM} cỡ M, 35.000 đồng` }).click()
  const sheet = page.getByRole('dialog', { name: ITEM })
  await expect(sheet.getByRole('button', { name: /M 35\.000/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(sheet.getByText('Không bắt buộc, tối đa 2')).toBeVisible()
  await expect(sheet.getByRole('checkbox', { name: new RegExp(`^${JELLY}`) })).toBeDisabled()
  await expect(sheet.getByRole('checkbox', { name: new RegExp(`^${JELLY}`) })).not.toBeChecked()
  await sheet.getByRole('checkbox', { name: new RegExp(`^${PEARL}`) }).check()
  await expect(sheet.getByTestId('unit-preview')).toContainText('40.000')
  await check(page, 'pos-add-item-modifiers')
  await sheet.getByRole('button', { name: `Thêm 1 × ${ITEM} · M` }).click()
  await expect(sheet).toHaveCount(0)

  const line = page.getByRole('list', { name: 'Các món trong đơn' }).getByRole('listitem').filter({ hasText: ITEM })
  await expect(line).toContainText(`1 × ${ITEM} · M`)
  await expect(line).toContainText(PEARL)
  await expect(line).toContainText('40.000')
  await expect(page.getByTestId('order-total')).toHaveText('40.000')
  await check(page, 'pos-order-modifiers')

  // 9. The takeaway order is paid in cash and prepared: preparation deducts the M recipe, its tea and the takeaway
  // cup. The topping has no recipe and uses no stock.
  await page.getByRole('button', { name: 'Thu tiền mặt' }).click()
  const cash = page.getByRole('dialog', { name: 'Thu tiền mặt' })
  await expect(cash.getByTestId('amount-due')).toHaveText('40.000')
  await cash.getByRole('button', { name: '50.000', exact: true }).click()
  await cash.getByRole('button', { name: 'Xác nhận đã thu' }).click()
  const paid = page.getByRole('dialog', { name: 'Đã thu tiền' })
  await expect(paid.getByTestId('server-change')).toHaveText('10.000')
  await paid.getByRole('button', { name: 'Xong, sang đơn mới' }).click()
  await expect(paid).toHaveCount(0)

  await page.goto(`/pos/${CODE}/preparation`)
  const card = page.getByRole('listitem', { name: new RegExp(`1 ${ITEM}`) })
  await card.getByRole('button', { name: 'Bắt đầu pha' }).click()
  await expect(card.getByText('Đang pha')).toBeVisible()

  await page.goto(`/operations/stock?branch=${CODE}`)
  const balance = (name: string) => page.getByRole('table').first().getByRole('row').filter({ hasText: name })
  await expect(balance(TEA)).toContainText('1.800 ml')
  await expect(balance(CUPS)).toContainText('49 cái')
  await page.getByRole('button', { name: `Xem lịch sử kho của ${CUPS}` }).click()
  const history = page.getByRole('table', { name: 'Lịch sử kho' })
  await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toContainText('-1 cái')
})

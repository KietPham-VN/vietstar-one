import type { Locator, Page } from '@playwright/test'
import { check } from './a11y'
import { expect, pageTo, publishRecipe, test } from './support'
import { expectInLine } from './visual/layout'

// The 06.3 screens: ingredients with a kind, pack units and a status; a company recipe whose packaging applies to
// takeaway only (PBD-10, AC-US-POS-013) and its history; modifier and branch recipes; stock received in packs; a takeaway
// sale consuming the packaging (scenarios 19, 20). Names carry a run suffix: the stack may already hold data.

/** One random suffix per run: branch codes are 2 to 10 capital letters or digits. */
const suffix = Math.random().toString(36).slice(2, 7).toUpperCase()
const CODE = `R${suffix}`
const BEANS = `Cà phê hạt ${suffix}`
const MILK = `Sữa đặc ${suffix}`
const ICE = `Đá viên ${suffix}`
const CUPS = `Ly nhựa ${suffix}`
const LIDS = `Nắp ly ${suffix}`
const PEARLS = `Trân châu đen ${suffix}`
const SUGAR = `Đường ${suffix}`
const CANE_SUGAR = `Đường mía ${suffix}`
const CATEGORY = `Cà phê ${suffix}`
const ITEM = `Bạc xỉu ${suffix}`
const GROUP = `Topping ${suffix}`
const TOPPING = `Trân châu ${suffix}`

/** A panel of the page, by its title. */
function panel(page: Page, title: string): Locator {
  return page.locator('vs-panel').filter({ has: page.getByRole('heading', { name: title, exact: true }) })
}

/** The line of a recipe being written that uses `ingredient`. */
function lineOf(scope: Locator, ingredient: string): Locator {
  return scope
    .getByRole('group', { name: /^Dòng \d+$/ })
    .filter({ has: scope.page().locator('option:checked', { hasText: new RegExp(`^${ingredient}$`) }) })
}

/** Fills line `n` (from 1) of a recipe being written; every service mode stays ticked. */
async function fillLine(scope: Locator, n: number, ingredient: string, quantity: string, unit: string): Promise<void> {
  await scope.getByLabel(`Nguyên liệu ${n}`, { exact: true }).selectOption({ label: ingredient })
  await scope.getByLabel(`Định lượng ${n}`, { exact: true }).fill(quantity)
  await scope.getByLabel(`Đơn vị ${n}`, { exact: true }).selectOption({ label: unit })
}

/** Line `n` applies to takeaway only. */
async function takeawayOnly(scope: Locator, n: number): Promise<void> {
  const line = scope.getByRole('group', { name: `Dòng ${n}`, exact: true })
  await line.getByRole('checkbox', { name: 'Tại chỗ' }).uncheck()
  await line.getByRole('checkbox', { name: 'Giao hàng' }).uncheck()
  await expect(line.getByRole('checkbox', { name: 'Mang đi' })).toBeChecked()
}

/** The row of an ingredient on the ingredients page. */
function ingredientRow(page: Page, name: string): Locator {
  return page.getByRole('row').filter({ has: page.getByRole('cell', { name, exact: true }) })
}

/** Opens the ingredients list afresh, at the page that shows `name`. */
async function showIngredient(page: Page, name: string): Promise<Locator> {
  await page.goto('/operations/ingredients')
  const row = ingredientRow(page, name)
  await pageTo(page, row)
  return row
}

/** The row of a size or a modifier in a panel of the recipes list, paged to. */
async function recipeRow(page: Page, title: 'Món' | 'Tùy chọn', name: string): Promise<Locator> {
  const list = panel(page, title)
  const row = list.getByRole('row').filter({ has: page.getByRole('link', { name, exact: true }) })
  await pageTo(list, row)
  return row
}

/** Opens the recipe of the item's only size from the recipes list. */
async function openItemRecipe(page: Page): Promise<void> {
  await page.goto('/operations/recipes')
  await (await recipeRow(page, 'Món', ITEM)).getByRole('link', { name: ITEM, exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: `Công thức: ${ITEM} · M` })).toBeVisible()
}

test.describe.configure({ mode: 'serial' })

test('ingredients have a kind, pack units and a status', async ({ adminPage: page }) => {
  test.setTimeout(180_000)
  await page.goto('/operations/ingredients')
  for (const [name, unit, kind] of [
    [BEANS, 'Gam (g)', 'Nguyên liệu thô'],
    [MILK, 'Mi-li-lít (ml)', 'Nguyên liệu thô'],
    [ICE, 'Gam (g)', 'Nguyên liệu thô'],
    [CUPS, 'Cái', 'Nguyên liệu thô'],
    [LIDS, 'Cái', 'Nguyên liệu thô'],
    [PEARLS, 'Gam (g)', 'Bán thành phẩm'],
    [SUGAR, 'Gam (g)', 'Nguyên liệu thô'],
  ] as const) {
    await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Tên nguyên liệu').fill(name)
    await dialog.getByLabel('Loại', { exact: true }).selectOption({ label: kind })
    await dialog.getByLabel('Đơn vị cơ bản').selectOption({ label: unit })
    if (name === PEARLS) await check(page, 'recipes-ingredient-create')
    await dialog.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(await showIngredient(page, name)).toContainText(kind)
  }

  // An unused ingredient: its name and base unit can change.
  await showIngredient(page, SUGAR)
  await page.getByRole('button', { name: `Sửa ${SUGAR}` }).click()
  const edit = page.getByRole('dialog', { name: 'Sửa nguyên liệu' })
  await expect(edit.getByLabel('Đơn vị cơ bản')).toBeEnabled()
  await edit.getByLabel('Tên nguyên liệu').fill(CANE_SUGAR)
  await edit.getByRole('button', { name: 'Lưu thay đổi' }).click()
  await expect(edit).toHaveCount(0)
  await expect(page.getByText('Đã lưu nguyên liệu.')).toBeVisible()
  await showIngredient(page, CANE_SUGAR)

  // Pack units: a crate of 50 cups and a 1 kg bag of beans.
  for (const [name, unit, pack, factor, shown] of [
    [CUPS, 'cái', 'Thùng', '50', 'Thùng = 50 cái'],
    [BEANS, 'g', 'Bao', '1000', 'Bao = 1.000 g'],
  ] as const) {
    await showIngredient(page, name)
    await page.getByRole('button', { name: `Đơn vị đóng gói của ${name}` }).click()
    const dialog = page.getByRole('dialog', { name: `Đơn vị đóng gói: ${name}` })
    await expect(dialog.getByText('Chưa có đơn vị đóng gói nào.')).toBeVisible()
    await dialog.getByRole('button', { name: 'Thêm đơn vị đóng gói' }).click()
    await dialog.getByLabel('Tên 1', { exact: true }).fill(pack)
    await dialog.getByLabel(`Quy đổi (${unit}) 1`, { exact: true }).fill(factor)
    if (name === CUPS) await check(page, 'recipes-pack-units')
    await dialog.getByRole('button', { name: 'Lưu đơn vị đóng gói' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(await showIngredient(page, name)).toContainText(shown)
  }

  // A pack unit uses the base unit: it no longer changes.
  await showIngredient(page, CUPS)
  await page.getByRole('button', { name: `Sửa ${CUPS}` }).click()
  await expect(edit.getByLabel('Đơn vị cơ bản')).toBeDisabled()
  await expect(edit.getByText('Đã khóa: nguyên liệu đã có tồn kho, công thức hoặc đơn vị đóng gói dùng đơn vị này.')).toBeVisible()
  await check(page, 'recipes-ingredient-locked-unit')
  await edit.getByRole('button', { name: 'Hủy' }).click()
  await expect(edit).toHaveCount(0)

  // An unused ingredient is deactivated, then used again.
  await showIngredient(page, CANE_SUGAR)
  await page.getByRole('button', { name: `Ngừng dùng ${CANE_SUGAR}` }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm.getByRole('heading', { name: `Ngừng dùng ${CANE_SUGAR}?` })).toBeVisible()
  await confirm.getByRole('button', { name: 'Ngừng dùng' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('Đã ngừng dùng nguyên liệu.')).toBeVisible()
  await expect((await showIngredient(page, CANE_SUGAR)).getByText('Ngừng dùng', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: `Dùng lại ${CANE_SUGAR}` }).click()
  await confirm.getByRole('button', { name: 'Dùng lại' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('Đã dùng lại nguyên liệu.')).toBeVisible()
  await showIngredient(page, CANE_SUGAR)
  await expect(page.getByRole('button', { name: `Ngừng dùng ${CANE_SUGAR}` })).toBeVisible()
  await check(page, 'recipes-ingredients')
})

test('a company recipe applies packaging to takeaway only and keeps its versions', async ({ adminPage: page }) => {
  test.setTimeout(180_000)
  await page.goto('/operations/menu')
  await page.getByRole('button', { name: 'Thêm danh mục' }).click()
  const categoryDialog = page.getByRole('dialog')
  await categoryDialog.getByLabel('Tên danh mục').fill(CATEGORY)
  await categoryDialog.getByRole('button', { name: 'Thêm danh mục' }).click()
  await expect(categoryDialog).toHaveCount(0)
  await page.getByRole('link', { name: 'Thêm món' }).click()
  await page.getByLabel('Danh mục').selectOption({ label: CATEGORY })
  await page.getByLabel('Tên món').fill(ITEM)
  await page.getByRole('button', { name: 'Bỏ cỡ 2' }).click()
  await page.getByLabel('Tên cỡ 1').fill('M')
  await page.getByLabel('Giá cỡ 1 (VND)').fill('29.000')
  await page.getByRole('button', { name: 'Thêm món' }).click()
  await expect(page).toHaveURL(/\/operations\/menu$/)

  // Version 1: the cup applies to takeaway only (PBD-10), the rest to every service mode.
  await openItemRecipe(page)
  const form = panel(page, 'Ban hành phiên bản mới')
  await fillLine(form, 1, BEANS, '20', 'g')
  for (const [n, ingredient, quantity, unit] of [
    [2, MILK, '40', 'ml'],
    [3, ICE, '150', 'g'],
    [4, CUPS, '1', 'cái'],
    [5, CUPS, '1', 'cái'],
  ] as const) {
    await form.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    await fillLine(form, n, ingredient, quantity, unit)
  }
  await takeawayOnly(form, 4)
  // The same ingredient twice is refused while the two lines share a service mode.
  await form.getByRole('button', { name: 'Ban hành phiên bản 1' }).click()
  await expect(form.getByText('Nguyên liệu này đã có ở dòng trên cho cùng hình thức phục vụ.')).toBeVisible()
  await form.getByRole('button', { name: 'Bỏ dòng 5' }).click()
  await check(page, 'recipes-editor-service-modes')
  const cups = lineOf(form, CUPS)
  await expectInLine('y', {
    ingredient: cups.getByLabel(/^Nguyên liệu \d+$/),
    quantity: cups.getByLabel(/^Định lượng \d+$/),
    takeaway: cups.getByRole('checkbox', { name: 'Mang đi' }),
    remove: cups.getByRole('button', { name: /^Bỏ dòng \d+$/ }),
  })
  await publishRecipe(page, form, 'Ban hành phiên bản 1', `${CUPS}: 1 cái · Mang đi`)
  await expect(page.getByText('Đã ban hành phiên bản 1.')).toBeVisible()
  // The draft starts again from the version published.
  await expect(page.getByRole('heading', { name: 'Phiên bản hiện hành 1' })).toBeVisible()
  const current = page.getByRole('table', { name: 'Phiên bản hiện hành', exact: true })
  await expect(current.getByRole('row').filter({ hasText: CUPS })).toContainText('Mang đi')
  await expect(current.getByRole('row').filter({ hasText: BEANS })).toContainText('Mọi hình thức')

  // Version 2 starts from version 1 and adds the lid, for takeaway only. Until then there is nothing to publish.
  await expect(form.getByRole('button', { name: 'Ban hành phiên bản 2' })).toBeDisabled()
  await expect(form.getByText('Chưa có thay đổi so với công thức đang áp dụng.')).toBeVisible()
  await form.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
  await fillLine(form, 5, LIDS, '1', 'cái')
  await takeawayOnly(form, 5)
  await expect(lineOf(form, CUPS).getByRole('checkbox', { name: 'Tại chỗ' })).not.toBeChecked()
  await form.getByRole('button', { name: 'Ban hành phiên bản 2' }).click()
  await expect(page.getByRole('alertdialog').getByRole('listitem')).toHaveCount(1)
  await check(page, 'recipes-publish-confirm')
  await page.getByRole('alertdialog').getByRole('button', { name: 'Hủy' }).click()
  await publishRecipe(page, form, 'Ban hành phiên bản 2', `${LIDS}: 1 cái · Mang đi`)
  await expect(page.getByText('Đã ban hành phiên bản 2.')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Phiên bản hiện hành 2' })).toBeVisible()
  await expect(current.getByRole('row').filter({ hasText: LIDS })).toContainText('Mang đi')

  // The history lists both versions, the latest in force; a version opens to its own lines.
  const history = page.getByRole('list', { name: 'Phiên bản của công ty' })
  await expect(history.getByRole('listitem')).toHaveCount(2)
  const latest = history.getByRole('listitem').filter({ hasText: 'Phiên bản 2' })
  const first = history.getByRole('listitem').filter({ hasText: 'Phiên bản 1' })
  await expect(latest.getByText('Đang áp dụng')).toBeVisible()
  await expect(first.getByText('Đang áp dụng')).toHaveCount(0)
  await first.locator('summary').click()
  await expect(first.getByRole('row').filter({ hasText: CUPS })).toContainText('Mang đi')
  await expect(first.getByRole('row').filter({ hasText: LIDS })).toHaveCount(0)
  await check(page, 'recipes-history')

  // An ingredient a current recipe uses cannot be deactivated: the confirmation and the refusal name the recipe.
  await showIngredient(page, CUPS)
  await page.getByRole('button', { name: `Ngừng dùng ${CUPS}` }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm.getByRole('list', { name: 'Công thức đang dùng nguyên liệu' })).toContainText(ITEM)
  await confirm.getByRole('button', { name: 'Ngừng dùng' }).click()
  const refusal = confirm.getByRole('alert').filter({ hasText: 'Không ngừng dùng được.' })
  await expect(refusal).toContainText(ITEM)
  await check(page, 'recipes-ingredient-in-use')
  await confirm.getByRole('button', { name: 'Hủy' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(ingredientRow(page, CUPS)).toContainText('Đang dùng')
})

test('a modifier has its own recipe, and a branch its own until withdrawn', async ({ adminPage: page }) => {
  test.setTimeout(180_000)
  await page.goto('/operations/menu/modifier-groups/new')
  await page.getByLabel('Tên nhóm').fill(GROUP)
  await page.getByLabel('Tên tùy chọn 1').fill(TOPPING)
  await page.getByLabel('Giá tùy chọn 1 (VND)').fill('8.000')
  await page.getByRole('button', { name: 'Thêm nhóm' }).click()
  await expect(page).toHaveURL(/\/operations\/menu$/)

  // A modifier without a company recipe still sells; its recipe is published like a size's.
  await page.goto('/operations/recipes')
  const toppingRow = await recipeRow(page, 'Tùy chọn', TOPPING)
  await expect(toppingRow).toContainText('Chưa có công thức công ty')
  await check(page, 'recipes-list')
  await toppingRow.getByRole('link', { name: TOPPING, exact: true }).click()
  await expect(page).toHaveURL(/\/operations\/recipes\/modifiers\/[^/?]+/)
  await expect(page.getByRole('heading', { level: 1, name: `Công thức tùy chọn: ${GROUP} · ${TOPPING}` })).toBeVisible()
  await expect(page.getByText('Chưa có công thức công ty. Tùy chọn vẫn bán được')).toBeVisible()
  const form = panel(page, 'Ban hành phiên bản mới')
  await fillLine(form, 1, PEARLS, '30', 'g')
  await check(page, 'recipes-modifier')
  await publishRecipe(page, form, 'Ban hành phiên bản 1', `${PEARLS}: 30 g`)
  await expect(page.getByText('Đã ban hành phiên bản 1.')).toBeVisible()
  await expect(page.getByRole('table', { name: 'Phiên bản hiện hành', exact: true })).toContainText('30 g')
  await page.goto('/operations/recipes')
  await expect(await recipeRow(page, 'Tùy chọn', TOPPING)).toContainText('Phiên bản 1')

  await page.goto('/operations/branches/new')
  await page.getByLabel('Mã chi nhánh').fill(CODE)
  await page.getByLabel('Tên chi nhánh').fill(`Chi nhánh công thức ${suffix}`)
  await page.getByLabel('Địa chỉ').fill('1 Lê Lợi, Quận 1, TP. Hồ Chí Minh')
  await page.getByRole('button', { name: 'Tạo chi nhánh' }).click()
  await expect(page).toHaveURL(new RegExp(`/operations/branches/${CODE}$`))

  // The branch starts on the company recipe; its own version, with more ice, applies there.
  await openItemRecipe(page)
  await page.goto(`${page.url()}?branch=${CODE}`)
  const branch = panel(page, 'Công thức tại chi nhánh')
  await expect(branch.getByText('Đang áp dụng công thức của công ty, phiên bản 2.')).toBeVisible()
  // Even without a change the branch may publish: its copy stays when the company's recipe changes.
  await expect(branch.getByText('Giống công thức công ty. Ban hành để chi nhánh giữ nguyên công thức này khi công ty đổi.')).toBeVisible()
  await expect(branch.getByRole('button', { name: 'Ban hành phiên bản riêng 1' })).toBeEnabled()
  await lineOf(branch, ICE)
    .getByLabel(/^Định lượng \d+$/)
    .fill('200')
  await check(page, 'recipes-branch')
  await publishRecipe(page, branch, 'Ban hành phiên bản riêng 1', `${ICE}: 150 g → 200 g`)
  await expect(page.getByText('Đã ban hành phiên bản 1.')).toBeVisible()
  await expect(branch.getByText('Đang áp dụng công thức riêng của chi nhánh, phiên bản 1.')).toBeVisible()
  const applied = branch.getByRole('table', { name: `Công thức đang áp dụng tại ${CODE}`, exact: true })
  await expect(applied.getByRole('row').filter({ hasText: ICE })).toContainText('200 g')
  await expect(applied.getByRole('row').filter({ hasText: CUPS })).toContainText('Mang đi')
  const own = branch.getByRole('list', { name: `Phiên bản riêng của ${CODE}` })
  await expect(own.getByRole('listitem').filter({ hasText: 'Phiên bản 1' }).getByText('Đang áp dụng')).toBeVisible()
  // The company recipe is unchanged.
  await expect(
    page.getByRole('table', { name: 'Phiên bản hiện hành', exact: true }).getByRole('row').filter({ hasText: ICE }),
  ).toContainText('150 g')

  // Withdrawn, the branch uses the company recipe again; its version stays in the history.
  await branch.getByRole('button', { name: 'Rút công thức riêng' }).click()
  const confirm = page.getByRole('alertdialog')
  await expect(confirm.getByRole('heading', { name: 'Rút công thức riêng của chi nhánh?' })).toBeVisible()
  await check(page, 'recipes-branch-withdraw')
  await confirm.getByRole('button', { name: 'Rút công thức riêng' }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByText('Đã rút công thức riêng của chi nhánh.')).toBeVisible()
  await expect(branch.getByText('Đang áp dụng công thức của công ty, phiên bản 2.')).toBeVisible()
  await expect(own.getByRole('listitem').filter({ hasText: 'Phiên bản 1' })).toContainText('Đã rút lúc')
  await expect(branch.getByRole('button', { name: 'Rút công thức riêng' })).toHaveCount(0)
})

test('stock is received in packs, and a takeaway sale consumes the packaging', async ({ adminPage: page }) => {
  test.setTimeout(240_000)
  const balance = (name: string) => page.getByRole('table').first().getByRole('row').filter({ hasText: name })

  await page.goto(`/operations/branches/${CODE}`)
  const itemRow = page.getByRole('row').filter({ hasText: ITEM })
  await itemRow.getByRole('button', { name: 'Bán tại chi nhánh' }).click()
  await expect(itemRow.getByText('Đang bán')).toBeVisible()

  // Beans in 1 kg bags and cups in crates of 50, each priced per pack; the rest in standard units.
  for (const [ingredient, base, quantity, unit, cost, preview] of [
    [BEANS, 'g', '5', 'Bao', '250.000', 'Xem trước: 5 Bao = 5.000 g (1 Bao = 1.000 g)'],
    [CUPS, 'cái', '2', 'Thùng', '60.000', 'Xem trước: 2 Thùng = 100 cái (1 Thùng = 50 cái)'],
    [MILK, 'ml', '2', 'l', '80.000', '2 l = 2.000 ml'],
    [ICE, 'g', '10', 'kg', '5.000', '10 kg = 10.000 g'],
    [LIDS, 'cái', '100', 'cái', '300', undefined],
  ] as const) {
    await page.goto(`/operations/stock/receive?branch=${CODE}`)
    await page.getByLabel('Nguyên liệu').selectOption({ label: `${ingredient} (${base})` })
    await page.getByLabel('Số lượng').fill(quantity)
    await page.getByLabel('Đơn vị', { exact: true }).selectOption({ label: unit })
    await page.getByLabel(`Đơn giá (VND / ${unit})`).fill(cost)
    await page.getByLabel('Số chứng từ').fill(`PN-${suffix}`)
    if (preview) await expect(page.getByText(preview)).toBeVisible()
    if (ingredient === BEANS) {
      // The moment is typed, the day as dd/mm/yyyy and the time in 24 hours; Enter in it does not record the receipt.
      const now = new Date()
      const two = (part: number) => String(part).padStart(2, '0')
      const day = `${two(now.getDate())}/${two(now.getMonth() + 1)}/${String(now.getFullYear())}`
      const time = [two(now.getHours()), two(now.getMinutes())]
      await page.getByLabel('Thời điểm nhận hàng').fill(day)
      await page.getByLabel('Giờ nhận hàng').fill(time.join(''))
      await page.keyboard.press('Enter')
      await expect(page.getByLabel('Giờ nhận hàng')).toHaveValue(time.join(':'))
      await expect(page.getByLabel('Thời điểm nhận hàng')).toHaveValue(day)
      await expect(page).toHaveURL(/\/stock\/receive/)
    }
    if (ingredient === CUPS) await check(page, 'recipes-stock-receive-pack')
    await page.getByRole('button', { name: 'Ghi nhận nhập kho' }).click()
    await expect(page.getByText('Đã ghi nhận nhập kho.')).toBeVisible()
    await expect(page).toHaveURL(new RegExp(`/operations/stock\\?branch=${CODE}`))
  }
  await expect(balance(BEANS)).toContainText('5.000 g')
  await expect(balance(CUPS)).toContainText('100 cái')

  // Open a shift and sell one takeaway coffee for cash.
  await page.goto(`/pos/${CODE}`)
  await expect(page.getByRole('heading', { name: 'Mở ca' })).toBeVisible()
  await page.getByRole('button', { name: '5 vào tiền đầu ca' }).click()
  await page.getByRole('button', { name: '000 vào tiền đầu ca' }).click()
  await page.getByRole('button', { name: '0 vào tiền đầu ca', exact: true }).click()
  await page.getByRole('button', { name: '0 vào tiền đầu ca', exact: true }).click()
  await page.getByRole('button', { name: 'Mở ca với 500.000' }).click()
  await page.getByRole('button', { name: new RegExp(`^${ITEM} · M`) }).click()
  const sheet = page.getByRole('dialog', { name: ITEM })
  await sheet.getByRole('button', { name: `Thêm 1 × ${ITEM} · M` }).click()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByTestId('order-total')).toHaveText('29.000')
  await page.getByRole('button', { name: 'Thu tiền mặt' }).click()
  const cash = page.getByRole('dialog', { name: 'Thu tiền mặt' })
  await cash.getByRole('button', { name: '100.000', exact: true }).click()
  await cash.getByRole('button', { name: 'Xác nhận đã thu' }).click()
  const paid = page.getByRole('dialog', { name: 'Đã thu tiền' })
  await expect(paid.getByTestId('server-change')).toHaveText('71.000')
  await paid.getByRole('button', { name: 'Xong, sang đơn mới' }).click()

  // Preparation deducts the company recipe in force (version 2), with the cup and the lid of a takeaway order.
  await page.goto(`/pos/${CODE}/preparation`)
  const card = page.getByRole('listitem', { name: new RegExp(`1 ${ITEM}`) })
  await card.getByRole('button', { name: 'Bắt đầu pha' }).click()
  await expect(card.getByText('Đang pha')).toBeVisible()

  await page.goto(`/operations/stock?branch=${CODE}`)
  await expect(balance(BEANS)).toContainText('4.980 g')
  await expect(balance(MILK)).toContainText('1.960 ml')
  // The branch's own recipe (200 g of ice) was withdrawn before the sale.
  await expect(balance(ICE)).toContainText('9.850 g')
  await expect(balance(CUPS)).toContainText('99 cái')
  await expect(balance(LIDS)).toContainText('99 cái')
  const history = page.getByRole('table', { name: 'Lịch sử kho' })
  await page.getByRole('button', { name: `Xem lịch sử kho của ${CUPS}` }).click()
  await expect(page.getByRole('button', { name: `Xem lịch sử kho của ${CUPS}` })).toHaveAttribute('aria-pressed', 'true')
  // The receipt shows the packs it was entered in.
  await expect(history.getByRole('row').filter({ hasText: 'Nhập kho' })).toContainText('2 Thùng × 50 cái')
  await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toContainText('-1 cái')
  await check(page, 'recipes-stock-pack-history')
  await page.getByRole('button', { name: `Xem lịch sử kho của ${LIDS}` }).click()
  await expect(page.getByRole('button', { name: `Xem lịch sử kho của ${LIDS}` })).toHaveAttribute('aria-pressed', 'true')
  await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toContainText('-1 cái')
})

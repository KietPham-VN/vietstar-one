import type { Page } from '@playwright/test'
import { check } from './a11y'
import { createActivatedUser, expect, expectDashboard, publishRecipe, signIn, test, uniqueUsername } from './support'

// The 06.1 demonstration (roadmap §9.2) through the production screens: set up a branch, its menu, ingredients,
// recipes and stock; open a shift; sell two iced coffees for cash; prepare and serve them; read the day's figures.
// Every name carries a run suffix, so the spec runs on a stack that already holds data.

const SIZES = [
  { name: '1280x800', viewport: { width: 1280, height: 800 } },
  { name: '1024x768', viewport: { width: 1024, height: 768 } },
  { name: '768x1024', viewport: { width: 768, height: 1024 } },
]

/** axe (WCAG 2.1 AA) and, with E2E_SCREENSHOTS, a screenshot at desktop, landscape and portrait tablet sizes. */
async function checkSizes(page: Page, name: string, ready: () => Promise<void>): Promise<void> {
  for (const size of SIZES) {
    await page.setViewportSize(size.viewport)
    await ready()
    await check(page, `pos-${name}-${size.name}`)
  }
  await page.setViewportSize(SIZES[0]?.viewport ?? { width: 1280, height: 800 })
}

/**
 * The row of a keyset-paged list that names `name`: on a stack that kept the data of earlier runs it may be on a later
 * page, so the pages are followed with the footer's "Sau" until it shows. A list of one page has no footer.
 */
async function findRow(page: Page, name: string): Promise<void> {
  const cell = page.getByRole('cell', { name, exact: true })
  const next = page.getByRole('navigation', { name: 'Phân trang' }).getByRole('button', { name: 'Sau' })
  // Opened afresh: right after a change the list still shows the rows from before it.
  await page.reload()
  await page.waitForLoadState('networkidle')
  while (!(await cell.isVisible()) && (await next.isEnabled({ timeout: 2_000 }).catch(() => false))) {
    const shown = await page.getByText(/^Trang \d+$/).textContent()
    await next.click()
    await expect(page.getByText(/^Trang \d+$/)).not.toHaveText(shown ?? '')
  }
  await expect(cell).toBeVisible()
}

/** One random suffix per run: branch codes are 2 to 10 capital letters or digits. */
const suffix = Math.random().toString(36).slice(2, 7).toUpperCase()
const CODE = `E${suffix}`
const BEANS = `Cà phê hạt ${suffix}`
const MILK = `Sữa đặc ${suffix}`
const ICE = `Đá ${suffix}`
const CUPS = `Ly nhựa ${suffix}`
const ITEM = `Cà phê sữa đá ${suffix}`
const CATEGORY = `Cà phê ${suffix}`

test.describe.configure({ mode: 'serial' })

test('the 06.1 demonstration runs through the production screens', async ({ adminPage: page }) => {
  test.setTimeout(360_000)
  const figure = (name: string) => page.locator(`[data-figure="${name}"]`)
  const balance = (name: string) => page.getByRole('table').first().getByRole('row').filter({ hasText: name })

  // 1. A branch, a category, the item with variant M at 29.000, four ingredients, the recipe, listed at the branch.
  await page.goto('/operations/branches/new')
  await page.getByLabel('Mã chi nhánh').fill(CODE)
  await page.getByLabel('Tên chi nhánh').fill(`Chi nhánh E2E ${suffix}`)
  await page.getByLabel('Địa chỉ').fill('1 Lê Lợi, Quận 1, TP. Hồ Chí Minh')
  await check(page, 'operations-branch-create')
  await page.getByRole('button', { name: 'Tạo chi nhánh' }).click()
  await expect(page).toHaveURL(new RegExp(`/operations/branches/${CODE}$`))
  await expect(page.getByText('Đã tạo chi nhánh.')).toBeVisible()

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
  await check(page, 'operations-menu-item')
  await page.getByRole('button', { name: 'Thêm món' }).click()
  await expect(page).toHaveURL(/\/operations\/menu$/)
  await expect(page.getByRole('cell', { name: ITEM, exact: true })).toBeVisible()
  await check(page, 'operations-menu')

  await page.goto('/operations/ingredients')
  for (const [name, unit] of [
    [BEANS, 'Gam (g)'],
    [MILK, 'Mi-li-lít (ml)'],
    [ICE, 'Gam (g)'],
    [CUPS, 'Cái'],
  ] as const) {
    await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Tên nguyên liệu').fill(name)
    await dialog.getByLabel('Đơn vị cơ bản').selectOption({ label: unit })
    await dialog.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    await expect(dialog).toHaveCount(0)
    await findRow(page, name)
  }
  await check(page, 'operations-ingredients')

  // 18 g is entered as 0,018 kg: the decimal travels to the database and back exactly.
  await page.goto('/operations/recipes')
  await page.getByRole('row').filter({ hasText: ITEM }).getByRole('link', { name: ITEM, exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Ban hành phiên bản mới' })).toBeVisible()
  const recipe = [
    [BEANS, '0,018', 'kg'],
    [MILK, '30', 'ml'],
    [ICE, '150', 'g'],
    [CUPS, '1', 'cái'],
  ] as const
  for (const [i, [ingredient, quantity, unit]] of recipe.entries()) {
    if (i > 0) await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
    await page.getByLabel(`Nguyên liệu ${i + 1}`).selectOption({ label: ingredient })
    await page.getByLabel(`Định lượng ${i + 1}`).fill(quantity)
    await page.getByLabel(`Đơn vị ${i + 1}`).selectOption({ label: unit })
  }
  await check(page, 'operations-recipe-editor')
  await publishRecipe(page, page, 'Ban hành phiên bản 1', `${BEANS}: 18 g`)
  await expect(page.getByText('Đã ban hành phiên bản 1.')).toBeVisible()
  for (const [name, shown] of [
    [BEANS, '18 g'],
    [MILK, '30 ml'],
    [ICE, '150 g'],
    [CUPS, '1 cái'],
  ] as const) {
    await expect(page.getByRole('row').filter({ hasText: name }).first()).toContainText(shown)
  }

  await page.goto(`/operations/branches/${CODE}`)
  const itemRow = page.getByRole('row').filter({ hasText: ITEM })
  await itemRow.getByRole('button', { name: 'Bán tại chi nhánh' }).click()
  await expect(itemRow.getByText('Đang bán')).toBeVisible()
  await check(page, 'operations-branch-detail')

  // 2. Receive 5 kg of beans, 2 l of condensed milk, 10 kg of ice and 100 cups, each with its unit cost: four lines of
  // one document, whose reference is entered once.
  await page.goto(`/operations/stock/receive?branch=${CODE}`)
  await page.getByLabel('Số chứng từ').fill(`PN-${suffix}`)
  for (const [ingredient, base, quantity, unit, cost] of [
    [BEANS, 'g', '5', 'kg', '250.000'],
    [MILK, 'ml', '2', 'l', '80000'],
    [ICE, 'g', '10', 'kg', '5.000'],
    [CUPS, 'cái', '100', 'cái', '1.200'],
  ] as const) {
    // Each ingredient is offered with its base unit.
    await page.getByLabel('Nguyên liệu').selectOption({ label: `${ingredient} (${base})` })
    await page.getByLabel('Số lượng').fill(quantity)
    await page.getByLabel('Đơn vị', { exact: true }).selectOption({ label: unit })
    await page.getByLabel(`Đơn giá (VND / ${unit})`).fill(cost)
    if (ingredient === BEANS) await check(page, 'operations-stock-receive')
    if (ingredient === CUPS) break
    await page.getByRole('button', { name: 'Ghi nhận và nhập tiếp' }).click()
    await expect(page.getByText(`Đã ghi nhận nhập kho: ${ingredient}`)).toBeVisible()
    await expect(page.getByLabel('Nguyên liệu')).toBeFocused()
    await expect(page.getByLabel('Nguyên liệu')).toHaveValue('')
    await expect(page.getByLabel('Số chứng từ')).toHaveValue(`PN-${suffix}`)
  }
  await page.getByRole('button', { name: 'Ghi nhận nhập kho' }).click()
  await expect(page.getByText('Đã ghi nhận nhập kho.')).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/operations/stock\\?branch=${CODE}`))
  await expect(balance(BEANS)).toContainText('5.000 g')
  await expect(balance(MILK)).toContainText('2.000 ml')
  await expect(balance(ICE)).toContainText('10.000 g')
  await expect(balance(CUPS)).toContainText('100 cái')
  await check(page, 'operations-stock')

  // 3. Open the shift with 500.000 VND. A second screen that tries the same afterwards is refused.
  const late = await page.context().newPage()
  await late.goto(`/pos/${CODE}`)
  await expect(late.getByRole('heading', { name: 'Mở ca' })).toBeVisible()

  await page.goto(`/pos/${CODE}`)
  await expect(page.getByRole('heading', { name: 'Mở ca' })).toBeVisible()
  await page.getByRole('button', { name: '5 vào tiền đầu ca' }).click()
  await page.getByRole('button', { name: '000 vào tiền đầu ca' }).click()
  await page.getByRole('button', { name: '0 vào tiền đầu ca', exact: true }).click()
  await page.getByRole('button', { name: '0 vào tiền đầu ca', exact: true }).click()
  await expect(page.getByLabel('Tiền đầu ca (VND)')).toHaveValue('500.000')
  await checkSizes(page, 'open-shift', () => expect(page.getByRole('heading', { name: 'Mở ca' })).toBeVisible())
  await page.getByRole('button', { name: 'Mở ca với 500.000' }).click()

  await late.getByLabel('Tiền đầu ca (VND)').fill('100000')
  await late.getByRole('button', { name: 'Mở ca với 100.000' }).click()
  await expect(late.getByText('Chi nhánh đã có ca đang mở. Tải lại để bán hàng trong ca đó.')).toBeVisible()
  await late.close()

  // 4. A takeaway order with 2 × M: the sheet opens with the only size chosen, quantity 1 and that size focused.
  const tile = page.getByRole('button', { name: new RegExp(`^${ITEM} · M`) })
  await expect(tile).toBeVisible()
  await expect(page.getByText('Chưa có món nào trong đơn')).toBeVisible()
  await checkSizes(page, 'order-empty', () => expect(tile).toBeVisible())
  await tile.click()
  const sheet = page.getByRole('dialog', { name: ITEM })
  await expect(sheet.getByRole('button', { name: /M 29\.000/ })).toHaveAttribute('aria-pressed', 'true')
  // Focus starts on the size, so a second or held Enter adds nothing.
  await expect(sheet.getByRole('button', { name: /M 29\.000/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(tile).toBeFocused()
  await expect(page.getByText('Chưa có món nào trong đơn')).toBeVisible()
  await tile.click()
  await sheet.getByRole('button', { name: 'Thêm một' }).click()
  await expect(sheet.getByTestId('line-preview')).toContainText('58.000')
  await checkSizes(page, 'add-item', () => expect(sheet).toBeVisible())
  // A double tap sends one line.
  await sheet.getByRole('button', { name: `Thêm 2 × ${ITEM} · M` }).dblclick()
  await expect(sheet).toHaveCount(0)
  await expect(page.getByTestId('order-total')).toHaveText('58.000')
  await expect(page.getByRole('list', { name: 'Các món trong đơn' }).getByRole('listitem')).toHaveCount(1)
  await expect(page).toHaveURL(/\?order=/)
  // A reload continues the same order.
  await page.reload()
  await expect(page.getByTestId('order-total')).toHaveText('58.000')
  await checkSizes(page, 'order', () => expect(page.getByTestId('order-total')).toHaveText('58.000'))

  // Take 100.000 in cash: the server confirms 42.000 change.
  await page.getByRole('button', { name: 'Thu tiền mặt' }).click()
  const cash = page.getByRole('dialog', { name: 'Thu tiền mặt' })
  await expect(cash.getByTestId('amount-due')).toHaveText('58.000')
  await cash.getByRole('button', { name: '100.000', exact: true }).click()
  await expect(cash.getByText('42.000')).toBeVisible()
  await checkSizes(page, 'cash-payment', () => expect(cash).toBeVisible())
  // The first answer is lost on the way back: the server took the payment, the screen does not know. Closed, the
  // dialog leaves the order shown as paid with a way to confirm again, which returns that payment (the same key) and
  // the server's change instead of collecting twice.
  let collected = 0
  await page.route('**/CollectCashPayment', async (route) => {
    if (collected++ === 0) {
      await route.fetch()
      await route.abort('connectionreset')
    } else {
      await route.continue()
    }
  })
  // On a low counter screen (1366 × 768) the form scrolls; what the cashier must see does not scroll away.
  await page.setViewportSize({ width: 1366, height: 768 })
  await cash.getByRole('button', { name: 'Xác nhận đã thu' }).click()
  // The modal hides the page's banner from assistive technology; the dialog shows the error itself.
  await expect(cash.getByRole('alert')).toBeInViewport({ ratio: 1 })
  await expect(cash.getByText('42.000')).toBeInViewport({ ratio: 1 })
  await check(page, 'pos-cash-failed')
  await page.setViewportSize({ width: 1280, height: 800 })
  await cash.getByRole('button', { name: 'Hủy' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Mất kết nối máy chủ' })).toBeVisible()
  const recover = page.getByRole('button', { name: 'Xem lại lần thu tiền' })
  await expect(recover).toBeEnabled()
  await recover.click()
  await expect(cash.getByLabel('Khách đưa (VND)')).toHaveValue('100.000')
  await cash.getByRole('button', { name: 'Xác nhận đã thu' }).click()
  const paid = page.getByRole('dialog', { name: 'Đã thu tiền' })
  await expect(paid.getByTestId('server-change')).toHaveText('42.000')
  await expect(paid.getByRole('button', { name: 'Xong, sang đơn mới' })).toBeFocused()
  await check(page, 'pos-cash-paid')
  await paid.getByRole('button', { name: 'Xong, sang đơn mới' }).click()
  await expect(page.getByText('Chưa có món nào trong đơn')).toBeVisible()
  await page.unroute('**/CollectCashPayment')
  expect(collected).toBe(2)

  // 5. Paid, not yet served: no gross sales, a prepayment of 58.000, 558.000 expected in the drawer.
  await page.goto(`/operations/figures?branch=${CODE}`)
  await expect(figure('orders-booked')).toHaveText('1')
  await expect(figure('booked-value')).toHaveText('58.000')
  await expect(figure('cash-collections')).toHaveText('58.000')
  await expect(figure('prepayments')).toHaveText('58.000')
  await expect(figure('gross-sales')).toHaveText('0')
  await expect(figure('drawer')).toHaveText('558.000')
  await expect(page.getByTestId('figures-now').getByTestId('figures-shift')).toHaveText(/^Ca mở \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/)

  // 6. Start preparation. The first answer is lost on the way back: the server consumed the recipe, the screen does
  // not know, and the retry with the same key returns that result instead of consuming again.
  await page.goto(`/pos/${CODE}/preparation`)
  const card = page.getByRole('listitem', { name: new RegExp(`2 ${ITEM}`) })
  await expect(card.getByText('Chờ pha')).toBeVisible()
  await expect(card.getByText('Đã thanh toán')).toBeVisible()
  await checkSizes(page, 'preparation', () => expect(card).toBeVisible())
  let answered = 0
  await page.route('**/MarkLinePrepared', async (route) => {
    if (answered++ === 0) {
      await route.fetch()
      await route.abort('connectionreset')
    } else {
      await route.continue()
    }
  })
  await card.getByRole('button', { name: 'Pha xong' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Mất kết nối máy chủ' })).toBeVisible()
  await card.getByRole('button', { name: 'Pha xong' }).click()
  await expect(card.getByText('Đã pha xong')).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'Mất kết nối máy chủ' })).toHaveCount(0)
  await page.unroute('**/MarkLinePrepared')
  expect(answered).toBe(2)

  await page.goto(`/operations/stock?branch=${CODE}`)
  await expect(balance(BEANS)).toContainText('4.964 g')
  await expect(balance(MILK)).toContainText('1.940 ml')
  await expect(balance(ICE)).toContainText('9.700 g')
  await expect(balance(CUPS)).toContainText('98 cái')
  // Repeating the request changed nothing: one consumption per ingredient, behind each balance.
  const history = page.getByRole('table', { name: 'Lịch sử kho' })
  for (const [name, consumed] of [
    [BEANS, '-36 g'],
    [MILK, '-60 ml'],
    [ICE, '-300 g'],
    [CUPS, '-2 cái'],
  ] as const) {
    await page.getByRole('button', { name: `Xem lịch sử kho của ${name}` }).click()
    await expect(page.getByRole('button', { name: `Xem lịch sử kho của ${name}` })).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByRole('heading', { name: 'Lịch sử kho' })).toBeInViewport()
    await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toHaveCount(1)
    await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toContainText(consumed)
    await expect(history.getByRole('row').filter({ hasText: 'Nhập kho' })).toHaveCount(1)
  }
  // The consumption opens to the order and the line it was deducted for (AC-US-POS-022-05).
  await history
    .getByRole('row')
    .filter({ hasText: 'Pha chế' })
    .getByRole('button', { name: /^Xem đơn hàng đã trừ kho/ })
    .click()
  const source = page.getByRole('dialog', { name: 'Nguồn trừ kho' })
  await expect(source).toContainText(`${CODE}-0001`)
  await expect(source.getByRole('listitem').filter({ hasText: 'Món đã trừ kho' })).toContainText(`2 × ${ITEM} · M`)
  await check(page, 'operations-stock-source')
  await source.getByRole('button', { name: 'Đóng' }).click()
  await expect(source).toHaveCount(0)
  // The history filters by period (AC-US-POS-022-02): nothing from a day still to come.
  await expect(page.getByLabel('Từ ngày')).toHaveAttribute('placeholder', 'Chọn ngày')
  await page.getByLabel('Từ ngày').fill('01/01/2099')
  await page.getByLabel('Từ ngày').press('Enter')
  await expect(page.getByText('Không có biến động kho phù hợp với bộ lọc')).toBeVisible()
  await page.getByLabel('Từ ngày').fill('')
  await page.getByLabel('Từ ngày').press('Enter')
  await expect(history.getByRole('row').filter({ hasText: 'Pha chế' })).toHaveCount(1)

  // 7. Serve the prepared line: gross sales 58.000, no prepayment left, each figure opens to its transactions.
  await page.goto(`/pos/${CODE}/preparation`)
  await expect(card.getByText('Đã pha xong')).toBeVisible()
  await card.getByRole('button', { name: 'Đã giao khách' }).click()
  await expect(card.getByRole('button')).toHaveCount(0)
  await expect(card.getByText('Đã giao khách')).toBeVisible()

  await page.goto(`/operations/figures?branch=${CODE}`)
  await expect(figure('gross-sales')).toHaveText('58.000')
  await expect(figure('prepayments')).toHaveText('0')
  await expect(figure('unpaid-served')).toHaveText('0')
  await expect(figure('cash-collections')).toHaveText('58.000')
  await expect(figure('drawer')).toHaveText('558.000')
  await page.getByRole('tab', { name: /^Món đã giao \(/ }).click()
  await expect(page.locator('[data-figure-lines="served"]').getByRole('row').filter({ hasText: CODE })).toContainText('58.000')
  await page.getByRole('tab', { name: /^Tiền thu \(/ }).click()
  await expect(page.locator('[data-figure-lines="collections"]').getByRole('row').filter({ hasText: CODE })).toContainText('58.000')
  await check(page, 'operations-figures')

  // 8. A drink handed over before it is paid for: it leaves the preparation list, and the order history is where the
  // cashier finds it again to collect.
  await page.goto(`/pos/${CODE}`)
  await tile.click()
  await sheet.getByRole('button', { name: `Thêm 1 × ${ITEM} · M` }).click()
  await expect(page.getByTestId('order-total')).toHaveText('29.000')
  await page.getByRole('link', { name: 'Pha chế' }).click()
  const owed = page.getByRole('listitem', { name: new RegExp(`1 ${ITEM}`) })
  for (const action of ['Pha xong', 'Đã giao khách']) await owed.getByRole('button', { name: action }).click()
  await expect(owed.getByRole('button')).toHaveCount(0)
  await page.getByRole('link', { name: 'Lịch sử đơn' }).click()
  const orders = page.getByRole('list', { name: 'Đơn hàng' }).getByRole('listitem')
  await expect(orders).toHaveCount(2)
  await expect(orders.first()).toContainText(`${CODE}-0002`)
  await expect(orders.last()).toContainText('Đã thanh toán')
  await checkSizes(page, 'order-history', () => expect(orders).toHaveCount(2))
  await page.getByRole('button', { name: 'Chưa thanh toán' }).click()
  await expect(orders).toHaveCount(1)
  await expect(orders).toContainText(`1 × ${ITEM} · M`)
  await expect(orders).toContainText('Đã giao khách')
  await expect(page).toHaveURL(/payment=unpaid/)
  await orders.getByRole('link', { name: /^Mở đơn vé 2/ }).click()
  await expect(page.getByTestId('order-total')).toHaveText('29.000')
  await page.getByRole('button', { name: 'Thu tiền mặt' }).click()
  await cash.getByRole('button', { name: '100.000', exact: true }).click()
  await cash.getByRole('button', { name: 'Xác nhận đã thu' }).click()
  await paid.getByRole('button', { name: 'Xong, sang đơn mới' }).click()
  await page.goto(`/pos/${CODE}/orders?payment=unpaid`)
  await expect(page.getByText('Không có đơn nào')).toBeVisible()
  await check(page, 'pos-order-history-empty')

  // Record a batch in the stock screen and trace both movements to the same batch.
  const brewed = `Cà phê pha ${suffix}`
  await page.goto('/operations/ingredients')
  await page.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
  const ingredientDialog = page.getByRole('dialog', { name: 'Thêm nguyên liệu' })
  await ingredientDialog.getByLabel('Tên nguyên liệu').fill(brewed)
  await ingredientDialog.getByLabel('Loại').selectOption({ label: 'Bán thành phẩm' })
  await ingredientDialog.getByLabel('Đơn vị cơ bản').selectOption({ label: 'Mi-li-lít (ml)' })
  await ingredientDialog.getByRole('button', { name: 'Thêm nguyên liệu' }).click()
  await expect(ingredientDialog).toHaveCount(0)
  await page.goto(`/operations/stock?branch=${CODE}`)
  await page.getByRole('link', { name: 'Ghi mẻ pha' }).click()
  await page.getByLabel('Cà phê bột', { exact: true }).selectOption({ label: BEANS })
  await page.getByLabel('Lượng bột đã dùng (g)').fill('40')
  await page.getByLabel('Cà phê pha', { exact: true }).selectOption({ label: brewed })
  await page.getByLabel('Lượng cà phê thu được (ml)').fill('90')
  await checkSizes(page, 'operations-coffee-batch', () => expect(page.getByRole('button', { name: 'Ghi mẻ pha' })).toBeEnabled())
  await page.getByRole('button', { name: 'Ghi mẻ pha' }).click()
  await expect(page.getByText('Đã ghi mẻ pha cà phê.')).toBeVisible()
  await page.getByRole('link', { name: 'Hủy' }).click()
  await expect(balance(BEANS)).toContainText('4.906 g')
  await expect(balance(brewed)).toContainText('90 ml')
  await page.getByRole('button', { name: `Xem lịch sử kho của ${BEANS}` }).click()
  const batchOut = history.getByRole('row').filter({ hasText: 'Xuất bột pha mẻ' })
  await expect(batchOut).toContainText('-40 g')
  const sourceCell = batchOut.getByRole('cell', { name: /^Mẻ [0-9a-f-]{36}$/ })
  await expect(sourceCell).toBeVisible()
  const sourceBatch = (await sourceCell.innerText()).trim()
  await page.getByRole('button', { name: `Xem lịch sử kho của ${brewed}` }).click()
  const batchIn = history.getByRole('row').filter({ hasText: 'Nhập cà phê pha' })
  await expect(batchIn).toContainText('+90 ml')
  await expect(batchIn.getByRole('cell', { name: sourceBatch, exact: true })).toBeVisible()
})

// vietstar-one#270, in the shift and with the menu of the demonstration above.
test('an order is taken on a phone, and a lost answer is not recorded twice', async ({ adminPage: page }) => {
  test.setTimeout(180_000)
  const tile = page.getByRole('button', { name: new RegExp(`^${ITEM} · M`) })
  const sheet = page.getByRole('dialog', { name: ITEM })
  const bar = page.getByTestId('order-bar')
  const add = async (quantity: number, note: string) => {
    await tile.click()
    for (let i = 1; i < quantity; i++) await sheet.getByRole('button', { name: 'Thêm một' }).click()
    await sheet.getByLabel('Ghi chú (không bắt buộc)').fill(note)
    await sheet.getByRole('button', { name: `Thêm ${quantity} × ${ITEM} · M` }).click()
  }
  /** Nothing is wider than the screen, and every button and field shown is at least 44 px to touch (the name of an
   * item in several sizes answers over its whole tile). */
  const fits = async (name: string) => {
    const measured = await page.evaluate(() => ({
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      small: [...document.querySelectorAll<HTMLElement>('button:not([data-item]), a.vs-button, input[type="search"]')]
        .map((element) => ({ text: element.textContent.trim(), box: element.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44))
        .map(({ text, box }) => `${text} ${Math.round(box.width)}×${Math.round(box.height)}`),
    }))
    expect(measured, name).toEqual({ overflow: 0, small: [] })
    await check(page, `pos-phone-${name}`)
  }

  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 740 })
    await page.goto(`/pos/${CODE}`)
    await expect(tile).toBeVisible()
    await fits(`menu-${width}`)
    await page.getByRole('searchbox').fill('ca phe sua')
    await tile.click()
    await expect(sheet).toBeVisible()
    await fits(`sheet-${width}`)
    // Back closes the sheet and stays on the counter.
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/pos/${CODE}$`))
    await add(2, 'ít đá')
    await expect(bar).toContainText(`Đã thêm 2 × ${ITEM} · M vào vé`)
    await expect(bar).toContainText('2 món')
    await expect(page.getByRole('searchbox')).toHaveValue('ca phe sua')
    await add(1, '')
    await expect(bar).toContainText('3 món')
    await expect(bar).toContainText('87.000')
    await bar.getByRole('button', { name: 'Xem đơn' }).click()
    await expect(page.getByRole('list', { name: 'Các món trong đơn' }).getByRole('listitem')).toHaveCount(2)
    await fits(`order-${width}`)
    await page.goBack()
    await expect(bar).toBeVisible()
    await expect(page).toHaveURL(/\?order=[^&]+$/)
  }

  // The server records the line; its answer never arrives, and the page is reloaded.
  let sent = 0
  await page.route('**/AddOrderLine', async (route) => {
    if (sent++ > 0) return route.continue()
    await route.fetch()
    await route.abort('connectionreset')
  })
  await add(1, 'mất mạng')
  await expect(sheet.getByRole('alert')).toBeVisible()
  await page.reload()
  const notice = page.getByTestId('pending-notice')
  await expect(notice).toContainText(ITEM)
  await fits('pending-390')
  await notice.getByRole('button', { name: 'Gửi lại' }).click()
  await expect(notice).toHaveCount(0)
  await expect(bar).toContainText('4 món')
  await page.unroute('**/AddOrderLine')
  expect(sent).toBe(2)

  // The phone layout ends at 768 px.
  await page.setViewportSize({ width: 767, height: 900 })
  await expect(bar).toBeVisible()
  await page.setViewportSize({ width: 768, height: 900 })
  await expect(bar).toHaveCount(0)
  await expect(page.getByTestId('order-total')).toHaveText('116.000')

  await page.goto(`/pos/${CODE}/preparation`)
  await expect(page.getByRole('listitem', { name: new RegExp(`2 ${ITEM}`) }).first()).toBeVisible()
})

test('operations screens follow the permissions of the signed-in user', async ({ adminPage: page, browser }) => {
  test.setTimeout(180_000)
  const roleName = uniqueUsername('e2e-pos-viewer')
  await page.goto('/admin/roles/new')
  await page.getByLabel('Tên', { exact: true }).fill(roleName)
  await page.getByLabel('Chi nhánh: Xem', { exact: true }).check()
  await page.getByLabel('Đơn hàng: Xem', { exact: true }).check()
  await page.getByRole('button', { name: 'Tạo vai trò' }).click()
  await expect(page.getByText('Đã tạo vai trò.')).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/roles\/(?!new$)[^/]+$/)

  const user = await createActivatedUser(page, browser, 'e2e-pos-user')
  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await signIn(userPage, user.username, user.password)
  await expectDashboard(userPage)

  // Without any operations permission: no entry in the navigation, and the address is refused.
  await expect(userPage.getByRole('link', { name: 'Bán hàng & pha chế' })).toHaveCount(0)
  await userPage.goto('/pos')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userPage.goto('/operations/figures')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()

  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: 'Vai trò & quyền trực tiếp' }).click()
  await page.getByLabel('Vai trò', { exact: true }).selectOption({ label: roleName })
  const assign = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Gán vai trò' }) })
  await assign.getByLabel('Phạm vi').selectOption({ label: 'Toàn hệ thống' })
  await assign.getByRole('button', { name: 'Gán vai trò' }).click()
  await expect(page.getByText('Đã gán vai trò.')).toBeVisible()

  // Reading orders shows the POS entry and leads to the order history: offered at each branch, or opened at once when
  // there is one branch only. Selling and preparing still need their own permissions.
  await userPage.goto('/dashboard')
  await expect(userPage.getByRole('link', { name: 'Bán hàng & pha chế' }).first()).toBeVisible()
  await userPage.goto('/pos')
  const historyLinks = userPage.getByRole('link', { name: /^Lịch sử đơn tại / })
  await expect(historyLinks.or(userPage.getByRole('button', { name: 'Làm mới' })).first()).toBeVisible()
  await expect(userPage.getByRole('link', { name: /^(Bán hàng|Pha chế) tại / })).toHaveCount(0)
  await userPage.goto(`/pos/${CODE}/orders`)
  await expect(userPage.getByRole('button', { name: 'Làm mới' })).toBeVisible()
  await expect(userPage.getByRole('navigation', { name: 'Chế độ quầy' })).toHaveCount(0)
  await userPage.goto(`/pos/${CODE}`)
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userPage.goto('/operations/branches/new')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userContext.close()
})

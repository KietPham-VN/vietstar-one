import { type Browser, expect, test } from '@playwright/test'
import { applyTheme, capture, check, THEMES, type Theme } from './a11y'
import { adminContext, adminCredentials, createActivatedUser, expectDashboard, holdSignInRedirect, signIn } from './support'
import { unfold } from './side-menu'

// Design-system compliance: every screen passes WCAG 2.1 AA checks
// (including color contrast) in the fixed light appearance, and keyboard navigation works.
// Set E2E_SCREENSHOTS=1 to also write full-page screenshots to
// e2e/screenshots/ for comparison with the approved design references.

async function adminPage(browser: Browser, theme: Theme, viewport = { width: 1440, height: 900 }) {
  return adminContext(browser, { viewport, locale: 'vi-VN' }, (page) => applyTheme(page, theme))
}

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    // Adapted: the credential form, its error and the forgot-password,
    // reset-password and activation pages are Keycloak's now. The application
    // keeps /login (forwarding, or the expired-session notice).
    test('public screens', { tag: '@website' }, async ({ page }) => {
      await applyTheme(page, theme)
      await holdSignInRedirect(page)
      await page.goto('/login')
      await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'mở trang đăng nhập' })).toHaveAttribute('href', /^\/api\/auth\/login\?returnUrl=/)
      await check(page, `${theme}-login`)

      await page.goto('/login?expired=true&redirect=%2Fprofile')
      await expect(page.getByTestId('session-expired')).toBeVisible()
      await check(page, `${theme}-session-expired`)
      const leaving = page.waitForRequest('**/api/auth/login**')
      await page.getByRole('button', { name: 'Đăng nhập lại' }).click()
      expect(new URL((await leaving).url()).searchParams.get('returnUrl')).toBe('/profile')
    })

    // Tagged: runs in the `website` project, before specs that change products or contact details.
    test('public website', { tag: '@website' }, async ({ page }) => {
      await applyTheme(page, theme)
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: 'Máy pha cà phê cho quán và doanh nghiệp' })).toBeVisible()
      // Product shelves appear only once something is published; this section is always there.
      await expect(page.getByRole('heading', { level: 2, name: 'Mọi thứ cho một quầy cà phê pha máy' })).toBeVisible()
      await check(page, `${theme}-site-home`)

      await page.goto('/products')
      await expect(page.getByRole('heading', { level: 1, name: 'Danh mục sản phẩm' })).toBeVisible()
      await check(page, `${theme}-site-products`)

      const noMatch = encodeURIComponent(`no-match-${Date.now()}`)
      await page.goto(`/products?q=${noMatch}`)
      await expect(page.getByText('Không có sản phẩm phù hợp')).toBeVisible()
      await check(page, `${theme}-site-products-empty`)

      await page.goto('/products/does-not-exist')
      await expect(page.getByRole('heading', { level: 1, name: 'Không tìm thấy sản phẩm' })).toBeVisible()
      await check(page, `${theme}-site-product-not-found`)

      // A wrong address keeps the header and leads on to the catalogue and the contact details; the server says 404.
      const wrong = await page.goto('/does-not-exist')
      expect(wrong?.status()).toBe(404)
      await expect(page.getByRole('heading', { level: 1, name: 'Không tìm thấy trang' })).toBeVisible()
      await expect(page.getByRole('link', { name: 'Xem sản phẩm' })).toHaveAttribute('href', '/products')
      await expect(page.getByRole('link', { name: 'Liên hệ Vietstar' })).toHaveAttribute('href', '/contact')
      await expect(page.getByRole('navigation', { name: 'Điều hướng website' })).toBeAttached()
      await check(page, `${theme}-site-not-found`)

      await page.goto('/contact')
      await expect(page.getByRole('heading', { level: 1, name: 'Liên hệ' })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Gửi yêu cầu' })).toBeVisible()
      await check(page, `${theme}-site-contact`)
      // The lead form's inline errors (nothing is sent).
      await page.getByRole('button', { name: 'Gửi yêu cầu' }).click()
      await expect(page.getByText('Vui lòng đánh dấu đồng ý để Vietstar liên hệ với bạn.')).toBeVisible()
      await check(page, `${theme}-site-contact-lead-validation`)
    })

    test('administration screens', async ({ browser }) => {
      const { context, page } = await adminPage(browser, theme)
      await check(page, `${theme}-dashboard`)

      await page.goto('/profile')
      await expect(page.getByRole('heading', { level: 1, name: 'Hồ sơ của tôi' })).toBeVisible()
      await check(page, `${theme}-profile`)

      await page.goto('/sessions')
      await expect(page.getByRole('table', { name: 'Phiên đăng nhập' })).toBeVisible()
      await check(page, `${theme}-sessions`)

      await page.goto('/admin/users')
      await expect(page.getByRole('table', { name: 'Người dùng' })).toBeVisible()
      await check(page, `${theme}-users`)

      await page.goto('/admin/users/new')
      await page.getByRole('button', { name: 'Tạo người dùng' }).click()
      await page.getByLabel('Tên đăng nhập', { exact: true }).focus()
      await page.getByLabel('Email', { exact: true }).focus()
      await page.getByLabel('Tên hiển thị', { exact: true }).focus()
      await page.getByLabel('Tên đăng nhập', { exact: true }).focus()
      await expect(page.getByText('Vui lòng nhập trường này.').first()).toBeVisible()
      await check(page, `${theme}-user-create-validation`)

      // A known user (the administrator), not whichever row happens to be first.
      const admin = adminCredentials()
      await page.goto(`/admin/users?q=${encodeURIComponent(admin.identifier)}`)
      await page
        .getByRole('table', { name: 'Người dùng' })
        .getByRole('row')
        .filter({ has: page.getByText(admin.identifier, { exact: true }) })
        .getByRole('link', { name: /^Xem chi tiết / })
        .click()
      await expect(page.getByRole('tab', { name: 'Hồ sơ' })).toBeVisible()
      await check(page, `${theme}-user-detail-profile`)
      await page.getByRole('tab', { name: 'Vai trò & quyền trực tiếp' }).click()
      await expect(page.getByRole('table', { name: 'Vai trò được gán' })).toBeVisible()
      await check(page, `${theme}-user-detail-access`)
      await page.getByRole('tab', { name: 'Kiểm tra quyền hiệu lực' }).click()
      await expect(page.getByRole('table', { name: 'Quyền hiệu lực' })).toBeVisible()
      await page.getByLabel('Quyền cần kiểm tra').selectOption('identity.users.read')
      await check(page, `${theme}-user-detail-effective`)

      await page.goto('/admin/roles')
      await expect(page.getByRole('table', { name: 'Vai trò' })).toBeVisible()
      await check(page, `${theme}-roles`)
      // The built-in Administrator role exists on every installation.
      await page.getByRole('table', { name: 'Vai trò' }).getByRole('link', { name: 'Quản trị viên', exact: true }).click()
      await expect(page.getByRole('table', { name: 'Ma trận phân quyền' })).toBeVisible()
      await check(page, `${theme}-role-matrix`)
      await page.goto('/admin/roles/new')
      await expect(page.getByRole('table', { name: 'Ma trận phân quyền' })).toBeVisible()
      await check(page, `${theme}-role-create`)

      await page.goto('/admin/audit')
      await expect(page.getByRole('table', { name: 'Nhật ký kiểm tra' })).toBeVisible()
      await check(page, `${theme}-audit`)

      await page.goto('/admin/products')
      await expect(page.getByRole('table', { name: 'Sản phẩm' })).toBeVisible()
      await check(page, `${theme}-products`)

      await page.goto('/admin/products/new')
      await page.getByRole('button', { name: 'Tạo bản nháp' }).click()
      await expect(page.getByText('Vui lòng nhập trường này.').first()).toBeVisible()
      await check(page, `${theme}-product-create-validation`)

      await page.goto('/admin/site')
      await expect(page.getByRole('heading', { level: 1, name: 'Thông tin liên hệ' })).toBeVisible()
      await check(page, `${theme}-site-contact-settings`)

      await page.goto('/admin/leads')
      await expect(page.getByRole('table', { name: 'Khách để lại số' })).toBeVisible()
      await check(page, `${theme}-leads`)

      await page.goto('/sessions')
      await page.getByRole('button', { name: 'Đăng xuất khỏi mọi thiết bị' }).click()
      await expect(page.getByRole('alertdialog')).toBeVisible()
      await check(page, `${theme}-confirm-dialog`)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await context.close()
    })
  })
}

test('permission-denied state for a user without administration permissions', async ({ browser }) => {
  const { context, page } = await adminPage(browser, 'light')
  const user = await createActivatedUser(page, browser, 'e2e-design')
  await context.close()

  for (const theme of THEMES) {
    const userContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const userPage = await userContext.newPage()
    await applyTheme(userPage, theme)
    await signIn(userPage, user.username, user.password)
    await expectDashboard(userPage)
    await userPage.goto('/admin/roles')
    await expect(userPage.getByTestId('permission-denied')).toBeVisible()
    await check(userPage, `${theme}-permission-denied`)
    await userContext.close()
  }
})

test('responsive shell: sidebar becomes a drawer below 1024px', async ({ browser }) => {
  for (const [name, viewport] of [
    ['tablet', { width: 768, height: 1024 }],
    ['mobile', { width: 390, height: 844 }],
  ] as const) {
    const { context, page } = await adminPage(browser, 'light', viewport)
    const sidebarLink = page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name: 'Người dùng' })
    await expect(sidebarLink).toBeHidden()
    await page.getByRole('button', { name: 'Mở menu điều hướng' }).click()
    await unfold(page.getByRole('dialog').getByRole('navigation'))
    await expect(page.getByRole('dialog').getByRole('link', { name: 'Người dùng' })).toBeVisible()
    await capture(page, `${name}-navigation-drawer`)
    await page.getByRole('dialog').getByRole('link', { name: 'Người dùng' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()
    await check(page, `${name}-users`)
    await page.goto('/admin/users/new')
    await check(page, `${name}-user-create`)
    await context.close()
  }
})

test('keyboard: skip link, collapsible sidebar and user menu', async ({ browser }) => {
  const { context, page } = await adminPage(browser, 'light')

  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Chuyển đến nội dung chính' })
  await expect(skip).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()

  const collapse = page.getByRole('button', { name: 'Thu gọn thanh điều hướng' })
  await collapse.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: 'Mở rộng thanh điều hướng' })).toHaveAttribute('aria-expanded', 'false')
  await capture(page, 'light-sidebar-collapsed')
  await page.getByRole('button', { name: 'Mở rộng thanh điều hướng' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Thu gọn thanh điều hướng' })).toHaveAttribute('aria-expanded', 'true')

  const menu = page.getByRole('button', { name: 'Tài khoản' })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Đăng xuất' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: 'Đăng xuất' })).toHaveCount(0)
  await expect(menu).toBeFocused()

  await page.keyboard.press('Control+k')
  const palette = page.getByRole('combobox', { name: 'Tìm trang và thao tác' })
  await expect(palette).toBeFocused()
  await capture(page, 'light-command-palette')
  // The field stays where it is, whatever the number of results.
  const place = await palette.boundingBox()
  await palette.fill('không có trang này')
  await expect(page.getByText('Không có trang hoặc thao tác phù hợp.')).toBeVisible()
  expect(await palette.boundingBox()).toEqual(place)
  await palette.fill('Vai trò'.slice(0, 4))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/roles$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Vai trò' })).toBeVisible()
  await context.close()
})

test('shell: the open page is in view in the menu, a wrong address keeps the menu, a phone shows the way up', async ({ browser }) => {
  const { context, page } = await adminPage(browser, 'light', { width: 1366, height: 620 })
  const menu = page.getByRole('navigation', { name: 'Điều hướng chính' })
  const current = menu.locator('[aria-current="page"]')
  const top = () => menu.evaluate((element) => element.scrollTop)
  await unfold(menu)
  await expect(page.getByTestId('menu-more')).toBeVisible()

  await page.goto('/admin/audit')
  await expect(current).toHaveText('Nhật ký kiểm tra')
  await expect(current).toBeInViewport({ ratio: 1 })
  await expect(page.getByTestId('menu-more')).toBeHidden()
  // An item already in view leaves the menu where it is.
  const before = await top()
  await menu.getByRole('link', { name: 'Người dùng', exact: true }).click()
  await expect(current).toHaveText('Người dùng')
  expect(await top()).toBe(before)

  const wrong = await page.goto('/admin/does-not-exist')
  expect(wrong?.status()).toBe(404)
  await expect(page.getByRole('heading', { level: 1, name: 'Không tìm thấy trang' })).toBeVisible()
  await expect(menu).toBeVisible()
  await check(page, 'light-staff-not-found')
  await page.getByRole('link', { name: 'Về trang tổng quan' }).click()
  await expect(page).toHaveURL(/\/dashboard$/)

  await page.goto('/admin')
  await expect(page).toHaveURL(/\/dashboard$/)

  await page.setViewportSize({ width: 360, height: 740 })
  await page.goto('/admin/roles/new')
  const levels = page.getByRole('navigation', { name: 'Đường dẫn' }).getByRole('listitem').filter({ visible: true })
  await expect(levels).toHaveText('Vai trò & phân quyền', { useInnerText: true })
  expect(await levels.locator('.truncate').evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(true)
  await context.close()
})

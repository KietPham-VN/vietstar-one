import { type Browser, expect, test } from '@playwright/test'
import { applyTheme, capture, check, THEMES, type Theme } from './a11y'
import { adminContext, adminCredentials, createActivatedUser, expectDashboard, login, text } from './support'

// Design-system compliance: every screen passes WCAG 2.1 AA checks
// (including color contrast) in both themes, and keyboard navigation works.
// Set E2E_SCREENSHOTS=1 to also write full-page screenshots to
// e2e/screenshots/ for comparison with the approved design references.

async function adminPage(browser: Browser, theme: Theme, viewport = { width: 1440, height: 900 }) {
  return adminContext(browser, { viewport, locale: 'vi-VN' }, (page) => applyTheme(page, theme))
}

for (const theme of THEMES) {
  test.describe(`${theme} theme`, () => {
    test('public screens', async ({ page }) => {
      await applyTheme(page, theme)
      await page.goto('/login')
      await expect(page.getByRole('heading', { level: 1, name: text.auth.login.title })).toBeVisible()
      await check(page, `${theme}-login`)

      await page.goto('/login?expired=true&redirect=%2Fprofile')
      await expect(page.getByTestId('session-expired')).toBeVisible()
      await check(page, `${theme}-session-expired`)

      await page.getByLabel(text.auth.login.identifier, { exact: true }).fill(`unknown.${theme}.${Date.now()}`)
      await page.getByLabel(text.auth.login.password, { exact: true }).fill('wrong password value')
      await page.getByRole('button', { name: text.auth.login.submit }).click()
      await expect(page.getByText(text.auth.login.invalidCredentials)).toBeVisible()
      await check(page, `${theme}-login-error`)

      await page.goto('/forgot-password')
      await check(page, `${theme}-forgot-password`)
      await page.goto('/reset-password')
      await check(page, `${theme}-reset-missing-token`)
      await page.goto('/activate')
      await check(page, `${theme}-activate-missing-token`)
    })

    // Tagged: runs in the `website` project, before specs that change products or contact details.
    test('public website', { tag: '@website' }, async ({ page }) => {
      await applyTheme(page, theme)
      await page.goto('/')
      await expect(page.getByRole('heading', { level: 1, name: text.site.home.title })).toBeVisible()
      await expect(page.getByRole('heading', { level: 2, name: text.site.home.latestTitle })).toBeVisible()
      await check(page, `${theme}-site-home`)

      await page.goto('/products')
      await expect(page.getByRole('heading', { level: 1, name: text.site.products.title })).toBeVisible()
      await check(page, `${theme}-site-products`)

      await page.goto(`/products?q=${encodeURIComponent(`no-match-${Date.now()}`)}`)
      await expect(page.getByText(text.site.products.empty)).toBeVisible()
      await check(page, `${theme}-site-products-empty`)

      await page.goto('/products/does-not-exist')
      await expect(page.getByRole('heading', { level: 1, name: text.site.product.notFoundTitle })).toBeVisible()
      await check(page, `${theme}-site-product-not-found`)

      await page.goto('/contact')
      await expect(page.getByRole('heading', { level: 1, name: text.site.contact.title })).toBeVisible()
      await check(page, `${theme}-site-contact`)
    })

    test('administration screens', async ({ browser }) => {
      const { context, page } = await adminPage(browser, theme)
      await check(page, `${theme}-dashboard`)

      await page.goto('/profile')
      await expect(page.getByRole('heading', { level: 1, name: text.profile.title })).toBeVisible()
      await check(page, `${theme}-profile`)

      await page.goto('/sessions')
      await expect(page.getByRole('table', { name: text.sessions.title })).toBeVisible()
      await check(page, `${theme}-sessions`)

      await page.goto('/admin/users')
      await expect(page.getByRole('table', { name: text.users.title })).toBeVisible()
      await check(page, `${theme}-users`)

      await page.goto('/admin/users/new')
      await page.getByRole('button', { name: text.users.create.submit }).click()
      await page.getByLabel(text.fields.username, { exact: true }).focus()
      await page.getByLabel(text.fields.email, { exact: true }).focus()
      await page.getByLabel(text.fields.displayName, { exact: true }).focus()
      await page.getByLabel(text.fields.username, { exact: true }).focus()
      await expect(page.getByText(text.validation.required).first()).toBeVisible()
      await check(page, `${theme}-user-create-validation`)

      // A known user (the administrator), not whichever row happens to be first.
      const admin = adminCredentials()
      await page.goto(`/admin/users?q=${encodeURIComponent(admin.identifier)}`)
      await page
        .getByRole('table', { name: text.users.title })
        .getByRole('row')
        .filter({ has: page.getByText(admin.identifier, { exact: true }) })
        .getByRole('link')
        .click()
      await expect(page.getByRole('tab', { name: text.ui.userDetail.tabProfile })).toBeVisible()
      await check(page, `${theme}-user-detail-profile`)
      await page.getByRole('tab', { name: text.ui.userDetail.tabAccess }).click()
      await expect(page.getByRole('table', { name: text.users.assignments.title })).toBeVisible()
      await check(page, `${theme}-user-detail-access`)
      await page.getByRole('tab', { name: text.ui.userDetail.tabEffective }).click()
      await expect(page.getByRole('table', { name: text.users.effective.title })).toBeVisible()
      await page.getByLabel(text.ui.userDetail.inspectorLabel).selectOption('identity.users.read')
      await check(page, `${theme}-user-detail-effective`)

      await page.goto('/admin/roles')
      await expect(page.getByRole('table', { name: text.roles.title })).toBeVisible()
      await check(page, `${theme}-roles`)
      // The built-in Administrator role exists on every installation.
      await page.getByRole('table', { name: text.roles.title }).getByRole('link', { name: 'Administrator', exact: true }).click()
      await expect(page.getByRole('table', { name: text.ui.roles.matrix })).toBeVisible()
      await check(page, `${theme}-role-matrix`)
      await page.goto('/admin/roles/new')
      await expect(page.getByRole('table', { name: text.ui.roles.matrix })).toBeVisible()
      await check(page, `${theme}-role-create`)

      await page.goto('/admin/audit')
      await expect(page.getByRole('table', { name: text.audit.title })).toBeVisible()
      await check(page, `${theme}-audit`)

      await page.goto('/admin/products')
      await expect(page.getByRole('table', { name: text.catalog.list.title })).toBeVisible()
      await check(page, `${theme}-products`)

      await page.goto('/admin/products/new')
      await page.getByRole('button', { name: text.catalog.create.submit }).click()
      await expect(page.getByText(text.validation.required).first()).toBeVisible()
      await check(page, `${theme}-product-create-validation`)

      await page.goto('/admin/site')
      await expect(page.getByRole('heading', { level: 1, name: text.catalog.site.title })).toBeVisible()
      await check(page, `${theme}-site-contact-settings`)

      await page.goto('/sessions')
      await page.getByRole('button', { name: text.sessions.logoutAll }).click()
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
    await login(userPage, user.username, user.password)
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
    const sidebarLink = page.getByRole('navigation', { name: text.ui.shell.navigation }).getByRole('link', { name: text.nav.users })
    await expect(sidebarLink).toBeHidden()
    await page.getByRole('button', { name: text.ui.shell.openNavigation }).click()
    await expect(page.getByRole('dialog').getByRole('link', { name: text.nav.users })).toBeVisible()
    await capture(page, `${name}-navigation-drawer`)
    await page.getByRole('dialog').getByRole('link', { name: text.nav.users }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('heading', { level: 1, name: text.users.title })).toBeVisible()
    await check(page, `${name}-users`)
    await page.goto('/admin/users/new')
    await check(page, `${name}-user-create`)
    await context.close()
  }
})

test('keyboard: skip link, collapsible sidebar and user menu', async ({ browser }) => {
  const { context, page } = await adminPage(browser, 'light')

  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: text.nav.skipToContent })
  await expect(skip).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#main')).toBeFocused()

  const collapse = page.getByRole('button', { name: text.ui.shell.collapse })
  await collapse.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('button', { name: text.ui.shell.expand })).toHaveAttribute('aria-expanded', 'false')
  await capture(page, 'light-sidebar-collapsed')
  await page.getByRole('button', { name: text.ui.shell.expand }).press('Enter')
  await expect(page.getByRole('button', { name: text.ui.shell.collapse })).toHaveAttribute('aria-expanded', 'true')

  const menu = page.getByRole('button', { name: text.nav.userMenu })
  await menu.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: text.nav.logout })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: text.nav.logout })).toHaveCount(0)
  await expect(menu).toBeFocused()

  await page.keyboard.press('Control+k')
  const palette = page.getByRole('combobox', { name: text.ui.command.title })
  await expect(palette).toBeFocused()
  await capture(page, 'light-command-palette')
  await palette.fill(text.nav.roles.slice(0, 4))
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(/\/admin\/roles$/)
  await expect(page.getByRole('heading', { level: 1, name: text.roles.title })).toBeVisible()
  await context.close()
})

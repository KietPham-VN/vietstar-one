import { expect, test } from '@playwright/test'
import { adminCredentials, createActivatedUser, expectDashboard, login, text } from './support'

test('admin creates a user who activates by email and has no admin access', async ({ page, browser }) => {
  const admin = adminCredentials()
  await login(page, admin.identifier, admin.password)
  await expectDashboard(page)

  const user = await createActivatedUser(page, browser, 'e2e-activate')

  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await login(userPage, user.username, user.password)
  await expectDashboard(userPage)

  await expect(userPage.getByRole('link', { name: text.nav.users })).toHaveCount(0)
  await expect(userPage.getByText(text.nav.administration)).toHaveCount(0)

  await userPage.goto('/admin/users')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userContext.close()
})

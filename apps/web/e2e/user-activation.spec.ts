import { createActivatedUser, expect, expectDashboard, login, test, text } from './support'

test('admin creates a user who activates by email and has no admin access', async ({ adminPage: page, browser }) => {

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

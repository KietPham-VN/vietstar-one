import { createActivatedUser, expect, expectDashboard, signIn, test } from './support'

test('admin creates a user who activates by email and has no admin access', async ({ adminPage: page, browser }) => {
  const user = await createActivatedUser(page, browser, 'e2e-activate')

  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await signIn(userPage, user.username, user.password)
  await expectDashboard(userPage)

  await expect(userPage.getByRole('link', { name: 'Người dùng' })).toHaveCount(0)
  await expect(userPage.getByText('Quản trị truy cập (IAM)')).toHaveCount(0)

  await userPage.goto('/admin/users')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await userContext.close()
})

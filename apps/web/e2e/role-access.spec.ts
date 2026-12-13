import { createActivatedUser, expect, expectDashboard, login, test, text, uniqueUsername } from './support'

test('assigning a role grants access and removing it revokes access on the next request', async ({ adminPage: page, browser }) => {

  // Admin creates a role that can read users.
  const roleName = uniqueUsername('e2e-role')
  await page.goto('/admin/roles/new')
  await page.getByLabel(text.fields.name, { exact: true }).fill(roleName)
  await page.getByLabel(/identity\.users\.read/).check()
  await page.getByRole('button', { name: text.roles.editor.create }).click()
  // Wait for the role to exist: /admin/roles/new itself must not satisfy this,
  // or navigating on would abort the create request.
  await expect(page.getByText(text.roles.editor.created)).toBeVisible()
  await expect(page).toHaveURL(/\/admin\/roles\/(?!new$)[^/]+$/)

  const user = await createActivatedUser(page, browser, 'e2e-role-user')

  // Assign the role.
  await page.goto(`/admin/users/${user.id}`)
  await page.getByRole('tab', { name: text.ui.userDetail.tabAccess }).click()
  await page.getByLabel(text.fields.role, { exact: true }).selectOption({ label: roleName })
  await page.getByRole('button', { name: text.users.assignments.assign }).click()
  await expect(page.getByText(text.users.assignments.assigned)).toBeVisible()
  await expect(page.getByRole('link', { name: roleName })).toBeVisible()

  // The user now sees the user administration.
  const userContext = await browser.newContext()
  const userPage = await userContext.newPage()
  await login(userPage, user.username, user.password)
  await expectDashboard(userPage)
  await expect(userPage.getByRole('link', { name: text.nav.users }).first()).toBeVisible()
  await userPage.goto('/admin/users')
  await expect(userPage.getByRole('heading', { level: 1, name: text.users.title })).toBeVisible()
  await expect(userPage.getByTestId('permission-denied')).toHaveCount(0)

  // Remove the assignment. The confirmation dialog hides the page behind it
  // from the accessibility tree while the request runs, so the role link
  // "disappears" before the server has removed anything; the user page would
  // then load its permissions too early and keep the Users link (the flake
  // recorded in docs/adr/0005-storefront-hardening.md). The dialog closes only
  // once the server confirmed the removal. Holding the request makes that
  // race certain instead of load-dependent.
  await page.route('**/RemoveRoleAssignment', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    await route.continue()
  })
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: roleName }) })
  await row.getByRole('button', { name: text.users.assignments.remove }).click()
  const confirm = page.getByRole('alertdialog')
  await confirm.getByRole('button', { name: text.users.assignments.remove }).click()
  await expect(confirm).toHaveCount(0)
  await expect(page.getByRole('link', { name: roleName })).toHaveCount(0)

  // The next request reflects the revocation.
  await userPage.goto('/admin/users')
  await expect(userPage.getByTestId('permission-denied')).toBeVisible()
  await expect(userPage.getByRole('link', { name: text.nav.users })).toHaveCount(0)
  await userContext.close()
})

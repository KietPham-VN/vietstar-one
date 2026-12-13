import { adminContext, adminCredentials, expect, test } from './support'

// The session expires while two tabs are open. The stored administrator
// session is not revoked (other specs reuse it): this context stops presenting
// its cookie instead, which the server treats like an ended session.
test('an expired session leads every tab to sign-in on its own and back to the same page afterwards', async ({ browser }) => {
  const admin = adminCredentials()
  const { context, page } = await adminContext(browser, {}, (first) => first.clock.install())
  await page.goto('/admin/users?q=admin#results')
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()

  const other = await context.newPage()
  await other.goto('/profile')
  await expect(other.getByRole('heading', { level: 1, name: 'Hồ sơ của tôi' })).toBeVisible()

  await context.clearCookies()
  // Nobody touches either tab: the first one notices once the idle timeout
  // (30 minutes by default) has passed, the other one when the first tells it.
  await page.clock.fastForward('31:00')

  await expect(page).toHaveURL(/\/login\?/)
  const first = new URL(page.url())
  expect(first.searchParams.get('redirect')).toBe('/admin/users?q=admin#results')
  expect(first.searchParams.get('expired')).toBe('true')
  await expect(page.getByTestId('session-expired')).toBeVisible()
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toHaveCount(0)

  await expect(other).toHaveURL(/\/login\?/)
  expect(new URL(other.url()).searchParams.get('redirect')).toBe('/profile')
  await expect(other.getByTestId('session-expired')).toBeVisible()

  // Signing in again returns to the page, with its query and fragment; the
  // other tab follows to its own page.
  await page.getByLabel('Tên đăng nhập hoặc email', { exact: true }).fill(admin.identifier)
  await page.getByLabel('Mật khẩu', { exact: true }).fill(admin.password)
  await page.getByRole('button', { name: 'Đăng nhập' }).click()

  await expect(page).toHaveURL(/\/admin\/users\?q=admin#results$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()
  await expect(other).toHaveURL(/\/profile$/)
  await expect(other.getByRole('heading', { level: 1, name: 'Hồ sơ của tôi' })).toBeVisible()

  await context.close()
})

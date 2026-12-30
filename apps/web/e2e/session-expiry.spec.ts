import { adminContext, adminCredentials, expect, fillKeycloakSignIn, test } from './support'

// The session expires while two tabs are open. The stored administrator
// session is not revoked (other specs reuse it): this context stops presenting
// its cookie instead, which the server treats like an ended session.
// Adapted from 213da57:apps/web: the expired notice is the application's /login page,
// which stays until the user signs in again; the redirect target travels as returnUrl.
test('an expired session leads every tab to sign-in on its own and back to the same page afterwards', async ({ browser }) => {
  const admin = adminCredentials()
  const { context, page } = await adminContext(browser, {}, async (first) => {
    await first.clock.install()
  })
  await page.goto('/admin/users?q=admin#results')
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()

  const other = await context.newPage()
  await other.goto('/profile')
  await expect(other.getByRole('heading', { level: 1, name: 'Hồ sơ của tôi' })).toBeVisible()

  // Record where each tab is sent to sign in: /login?redirect=&expired=true.
  const loginUrls = new Map<string, URL>()
  for (const [name, tab] of [
    ['first', page],
    ['other', other],
  ] as const) {
    tab.on('framenavigated', (frame) => {
      if (frame !== tab.mainFrame()) return
      const url = new URL(frame.url())
      if (url.pathname === '/login' && !loginUrls.has(name)) loginUrls.set(name, url)
    })
  }

  await context.clearCookies()
  // Nobody touches either tab: the first one notices once the idle timeout
  // (30 minutes by default) has passed, the other one when the first tells it.
  await page.clock.fastForward('31:00')

  // Each tab says why it left its page, and stays there until its user signs in again.
  for (const tab of [page, other]) {
    await expect(tab.getByTestId('session-expired')).toBeVisible()
    await expect(tab).toHaveURL(/\/login\?/)
  }
  for (const tab of [page, other]) {
    await tab.getByRole('button', { name: 'Đăng nhập lại' }).click()
    await expect(tab.locator('#username')).toBeVisible()
  }
  const first = loginUrls.get('first')
  expect(first?.searchParams.get('redirect')).toBe('/admin/users?q=admin#results')
  expect(first?.searchParams.get('expired')).toBe('true')
  expect(loginUrls.get('other')?.searchParams.get('redirect')).toBe('/profile')

  // Signing in again returns to the page, with its query and fragment.
  await fillKeycloakSignIn(page, admin.identifier, admin.password)
  await expect(page).toHaveURL(/\/admin\/users\?q=admin#results$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()

  // The other tab needs no second sign-in: its Keycloak login page notices the new single sign-on session
  // (Keycloak's multi-tab login) and completes that tab's own authorization, back to its page. Filling the
  // form there would race that redirect and replay a used state.
  await expect(other).toHaveURL(/\/profile$/, { timeout: 20_000 })
  await expect(other.getByRole('heading', { level: 1, name: 'Hồ sơ của tôi' })).toBeVisible()

  await context.close()
})

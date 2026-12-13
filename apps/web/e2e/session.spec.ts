import { expect, test } from '@playwright/test'
import { adminCredentials, expectDashboard, login, logout, sessionCookie } from './support'

test('admin signs in with an HttpOnly session cookie and signs out cleanly', async ({ page, context }) => {
  const admin = adminCredentials()

  await login(page, admin.identifier, admin.password)
  await expectDashboard(page)

  const cookie = await sessionCookie(context)
  expect(cookie, 'session cookie is set').toBeDefined()
  expect(cookie?.httpOnly).toBe(true)
  if (cookie?.name.startsWith('__Host-')) {
    expect(cookie.secure).toBe(true)
    expect(cookie.path).toBe('/')
  }
  expect(cookie?.sameSite).not.toBe('None')

  // Scripts can neither read the cookie nor find credentials in web storage.
  const exposed = await page.evaluate(() => ({
    cookies: document.cookie,
    storage: JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  }))
  expect(exposed.cookies).not.toContain(cookie?.name ?? 'vietstar_session')
  expect(exposed.storage).not.toContain(admin.password)
  expect(exposed.storage).not.toContain(cookie?.value ?? '<none>')

  // A second tab of the same browser.
  const other = await context.newPage()
  await other.goto('/sessions')
  await expect(other.getByRole('heading', { level: 1, name: 'Phiên đăng nhập' })).toBeVisible()

  await logout(page)
  expect(await sessionCookie(context)).toBeUndefined()
  expect(new URL(page.url()).searchParams.has('redirect')).toBe(false)

  // Signing out on purpose ends the other tab too, without offering to return
  // to its page or calling the session expired.
  await expect(other).toHaveURL(/\/login$/)
  await expect(other.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible()
  await expect(other.getByTestId('session-expired')).toHaveCount(0)

  await page.goto('/admin/users')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await expect(page.getByRole('heading', { level: 1, name: 'Đăng nhập' })).toBeVisible()
})

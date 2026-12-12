import { expect, test } from '@playwright/test'
import { adminCredentials, expectDashboard, login, logout, sessionCookie, text } from './support'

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

  await logout(page)
  expect(await sessionCookie(context)).toBeUndefined()

  await page.goto('/admin/users')
  await expect(page).toHaveURL(/\/login\?redirect=/)
  await expect(page.getByRole('heading', { level: 1, name: text.auth.login.title })).toBeVisible()
})

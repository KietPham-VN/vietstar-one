import { expect, test } from '@playwright/test'
import { adminCredentials, expectDashboard, expectKeycloakSignIn, logout, sessionCookie, signIn } from './support'

// Adapted from 213da57:apps/web: sign-in happens on Keycloak behind the BFF, so the
// form is Keycloak's (#username, #password, #kc-login) and /login only forwards.
test('admin signs in with an HttpOnly session cookie and signs out cleanly', async ({ page, context }) => {
  const admin = adminCredentials()

  await signIn(page, admin.identifier, admin.password)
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
  const exposed = await page.evaluate(() => {
    let storage = ''
    for (const store of [localStorage, sessionStorage]) {
      for (let index = 0; index < store.length; index++) {
        const key = store.key(index) ?? ''
        storage += `${key}=${store.getItem(key) ?? ''};`
      }
    }
    return { cookies: document.cookie, storage }
  })
  expect(exposed.cookies).not.toContain(cookie?.name ?? 'vietstar_session')
  expect(exposed.storage).not.toContain(admin.password)
  expect(exposed.storage).not.toContain(cookie?.value ?? '<none>')

  // A second tab of the same browser.
  const other = await context.newPage()
  await other.goto('/sessions')
  await expect(other.getByRole('heading', { level: 1, name: 'Phiên đăng nhập' })).toBeVisible()

  await logout(page)
  expect(await sessionCookie(context)).toBeUndefined()

  // Signing out on purpose ends the other tab too (BroadcastChannel
  // vietstar.session), without offering to return to its page or calling the
  // session expired: it goes to sign in afresh.
  await expectKeycloakSignIn(other)
  expect(other.url()).not.toContain('expired')
  expect(other.url()).not.toContain(encodeURIComponent('/sessions'))

  await page.goto('/admin/users')
  await expectKeycloakSignIn(page)
})

test("the website's sign-in link goes straight to Keycloak and back to the dashboard", async ({ page }) => {
  const admin = adminCredentials()
  const visited: string[] = []
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname)
  })
  let sessionChecks = 0
  page.on('request', (request) => {
    if (request.url().includes('/GetCurrentUser')) sessionChecks++
  })

  await page.goto('/')
  await expect(page.locator('vs-root[ngh]'), 'the website has hydrated').toHaveCount(0)
  sessionChecks = 0
  await page.locator('a.site-sign-in').click()
  await expectKeycloakSignIn(page)
  expect(visited, 'no /login interstitial on the way').not.toContain('/login')
  expect(sessionChecks, 'no session check before leaving').toBe(0)

  await signIn(page, admin.identifier, admin.password, { from: 'current' })
  await expectDashboard(page)
  await logout(page)
})

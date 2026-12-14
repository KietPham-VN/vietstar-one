import type { Page } from '@playwright/test'
import {
  createActivatedUser,
  expect,
  expectDashboard,
  expectKeycloakSignIn,
  mailIds,
  newPassword,
  setPasswordInKeycloak,
  signIn,
  test,
  waitForActionLink,
} from './support'

// Ported from 213da57:apps/web e2e/password-reset.spec.ts: the reset now runs on Keycloak's pages and email, and keeps both
// legacy assertions: a reset by email ends the sessions signed in with the old password, and an unknown account gets
// the same confirmation as a real one.

/** Keycloak's "forgot password" page, reached from the sign-in page. */
async function requestReset(page: Page, identifier: string): Promise<string> {
  await page.goto('/login')
  await expectKeycloakSignIn(page)
  await page.getByRole('link', { name: 'Quên mật khẩu?' }).click()
  await page.locator('#username').fill(identifier)
  await page.locator('input[type="submit"], button[type="submit"]').first().click()
  const notice = page.getByText('Bạn sẽ sớm nhận được email hướng dẫn tiếp theo.')
  await expect(notice).toBeVisible()
  return (await notice.textContent())?.trim() ?? ''
}

async function sessionRefused(page: Page): Promise<boolean> {
  const response = await page.request.post('/vietstar.identity.v1.AuthService/GetCurrentUser', {
    headers: { 'content-type': 'application/grpc-web+proto', 'x-grpc-web': '1', origin: new URL(page.url()).origin },
    data: Buffer.from([0, 0, 0, 0, 0]),
  })
  const status = response.headers()['grpc-status'] ?? /grpc-status:\s*(\d+)/.exec((await response.body()).toString('latin1'))?.[1]
  return status === '16'
}

test('a password reset by email ends the old sessions and the old password', async ({ adminPage, browser }) => {
  const user = await createActivatedUser(adminPage, browser, 'e2e-reset')
  const signedIn = await browser.newContext()
  const oldPage = await signedIn.newPage()
  await signIn(oldPage, user.username, user.password)
  await expectDashboard(oldPage)
  expect(await sessionRefused(oldPage)).toBe(false)

  const recovery = await browser.newContext()
  const page = await recovery.newPage()
  const seen = await mailIds(user.email)
  await requestReset(page, user.email)
  const password = newPassword()
  await setPasswordInKeycloak(page, await waitForActionLink(user.email, seen), password)

  // "Sign out other devices" is ticked by default: the old session ends through back-channel logout.
  await expect.poll(() => sessionRefused(oldPage), { timeout: 10_000 }).toBe(true)

  const fresh = await browser.newContext()
  const check = await fresh.newPage()
  await signIn(check, user.username, user.password)
  await expect(check.locator('#input-error')).toContainText('Thông tin đăng nhập không đúng.')
  await signIn(check, user.username, password)
  await expectDashboard(check)
  await Promise.all([signedIn.close(), recovery.close(), fresh.close()])
})

test('an unknown account gets the same confirmation as a real one', async ({ adminPage, browser }) => {
  const user = await createActivatedUser(adminPage, browser, 'e2e-reset-known')
  const context = await browser.newContext()
  const page = await context.newPage()
  const known = await requestReset(page, user.email)
  const unknown = await requestReset(page, `khong-ton-tai-${Date.now()}@example.test`)
  expect(unknown).toBe(known)
  await context.close()
})

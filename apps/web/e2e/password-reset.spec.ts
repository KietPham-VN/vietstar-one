import { expect, test } from '@playwright/test'
import {
  adminCredentials,
  createActivatedUser,
  expectDashboard,
  login,
  newPassword,
  setPasswordFromLink,
  text,
  waitForTokenLink,
} from './support'

test('forgot-password email resets the password and invalidates old sessions', async ({ page, browser }) => {
  const admin = adminCredentials()
  await login(page, admin.identifier, admin.password)
  await expectDashboard(page)
  const user = await createActivatedUser(page, browser, 'e2e-reset')

  // The user has an existing session in one browser.
  const oldContext = await browser.newContext()
  const oldPage = await oldContext.newPage()
  await login(oldPage, user.username, user.password)
  await expectDashboard(oldPage)

  // ...and requests a reset from another.
  const resetContext = await browser.newContext()
  const resetPage = await resetContext.newPage()
  await resetPage.goto('/forgot-password')
  await resetPage.getByLabel(text.auth.login.identifier, { exact: true }).fill(user.email)
  await resetPage.getByRole('button', { name: text.auth.forgot.submit }).click()
  await expect(resetPage.getByText(text.auth.forgot.confirmation)).toBeVisible()

  const link = await waitForTokenLink(user.email, '/reset-password')
  const password = newPassword()
  await setPasswordFromLink(resetPage, link, password, { submit: text.auth.reset.submit, success: text.auth.reset.success })

  // The old session no longer works.
  await oldPage.goto('/profile')
  await expect(oldPage).toHaveURL(/\/login\?redirect=%2Fprofile/)

  // The old password is rejected with the generic message; the new one works.
  await login(resetPage, user.username, user.password)
  await expect(resetPage.getByText(text.auth.login.invalidCredentials)).toBeVisible()
  await login(resetPage, user.username, password)
  await expectDashboard(resetPage)

  await oldContext.close()
  await resetContext.close()
})

test('forgot-password shows the same confirmation for unknown accounts', async ({ page }) => {
  await page.goto('/forgot-password')
  await page.getByLabel(text.auth.login.identifier, { exact: true }).fill(`nobody-${Date.now()}@example.test`)
  await page.getByRole('button', { name: text.auth.forgot.submit }).click()
  await expect(page.getByText(text.auth.forgot.confirmation)).toBeVisible()
})

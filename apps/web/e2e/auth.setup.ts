import { test as setup } from '@playwright/test'
import { ADMIN_STATE, adminCredentials, expect, expectDashboard, signIn } from './support'

// Signs the administrator in once for the whole run; specs reuse the stored
// session through `adminPage` / `adminContext` (see support.ts).
setup('sign in as the administrator', async ({ page }) => {
  const admin = adminCredentials()
  await signIn(page, admin.identifier, admin.password)
  // An administrator bootstrapped with a password (candidate.ps1 bootstrap-admin, the CI web-e2e job) has a
  // temporary one: Keycloak asks for a new password at the first sign-in. The run keeps the same password,
  // which the realm allows (its password policy keeps no history), so later sign-ins in the suite still work.
  const dashboard = page.getByRole('heading', { level: 1, name: 'Tổng quan' })
  const passwordNew = page.locator('#password-new')
  await expect(dashboard.or(passwordNew)).toBeVisible()
  if (await passwordNew.isVisible()) {
    await passwordNew.fill(admin.password)
    await page.locator('#password-confirm').fill(admin.password)
    await page.locator('input[type="submit"], button[type="submit"]').first().click()
  }
  await expectDashboard(page)
  await page.context().storageState({ path: ADMIN_STATE })
})

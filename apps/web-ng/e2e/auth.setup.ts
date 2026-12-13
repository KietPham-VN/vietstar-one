import { test as setup } from '@playwright/test'
import { ADMIN_STATE, adminCredentials, expectDashboard, signIn } from './support'

// Signs the administrator in once for the whole run; specs reuse the stored
// session through `adminPage` / `adminContext` (see support.ts).
setup('sign in as the administrator', async ({ page }) => {
  const admin = adminCredentials()
  await signIn(page, admin.identifier, admin.password)
  await expectDashboard(page)
  await page.context().storageState({ path: ADMIN_STATE })
})

import { expect, type Locator } from '@playwright/test'

/** Opens every section of the side menu: they are folded at first, and stay as they are left in this tab. */
export async function unfold(menu: Locator): Promise<void> {
  await expect(menu.getByRole('link').first()).toBeVisible()
  for (const title of await menu.getByRole('button').all()) {
    if ((await title.getAttribute('aria-expanded')) === 'true') continue
    await title.click()
    // Before the next one is looked at: a second click would fold it again.
    await expect(title).toHaveAttribute('aria-expanded', 'true')
  }
}

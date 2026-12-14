import type { Page } from '@playwright/test'
import { expect, test } from './support'

/** Records every CSP violation the page reports, from the first script on. */
async function watchViolations(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { __cspViolations: string[] }).__cspViolations = seen
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.violatedDirective} ${event.blockedURI}`)
    })
  })
  return () => page.evaluate(() => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [])
}

test('public pages carry a strict CSP and hydrate without a violation', { tag: '@website' }, async ({ page }) => {
  const violations = await watchViolations(page)
  for (const path of ['/', '/products', '/contact']) {
    const response = await page.goto(path)
    const policy = (await response?.headerValue('content-security-policy')) ?? ''
    expect(policy).toContain("frame-ancestors 'none'")
    expect(/script-src ([^;]+)/.exec(policy)?.[1] ?? '').not.toMatch(/unsafe-(inline|eval)/)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    // Hydrated: the event-replay contract ran and Angular took over the server markup.
    await expect.poll(() => page.evaluate(() => document.querySelector('[ng-version]') !== null)).toBe(true)
    expect(await violations()).toEqual([])
  }
})

test('staff pages work under the CSP', async ({ adminPage: page }) => {
  const violations = await watchViolations(page)
  for (const path of ['/dashboard', '/admin/users', '/admin/products']) {
    const response = await page.goto(path)
    expect((await response?.headerValue('content-security-policy')) ?? '').toContain("default-src 'self'")
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
    expect(await violations()).toEqual([])
  }
})

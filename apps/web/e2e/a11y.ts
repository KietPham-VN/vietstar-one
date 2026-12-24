import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export type Theme = 'light'
export const THEMES: Theme[] = ['light']
const SCREENSHOT_DIR = join(import.meta.dirname, 'screenshots')
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']
/** Data still loading: skeleton placeholders and the shared loading state. */
// src/app/shared/ui/states.spec.ts checks that the loading components render this.
export const LOADING = '.vs-skeleton, vs-loading-state'

/** Sets the OS appearance used by the fixed-light design checks. */
export async function applyTheme(page: Page, theme: Theme) {
  await page.emulateMedia({ colorScheme: theme })
}

/**
 * Waits until the screen shows its loaded content in its final colors: no
 * skeletons or loading states, eager images decoded, and every finite
 * animation or transition (entrances, 100 ms state changes) finished.
 * Infinite ones (a busy button's spinner) are left alone, and so is the
 * sign-in page's "redirecting" status, which is the page's content.
 */
export async function settle(page: Page) {
  // The Angular app's loading markup (shared/ui/states.ts, the public catalog's
  // placeholders); the React selectors it replaced matched nothing (audit WEB-03).
  await expect(page.locator(LOADING)).toHaveCount(0)
  // Messages are transient: each lasts 3 s, then fades, and axe would measure its text mid-fade. The screen is
  // checked at rest, once they are gone.
  await expect(page.locator('.ant-message-notice')).toHaveCount(0)
  await page.evaluate(async () => {
    const images = [...document.images].filter((image) => image.loading !== 'lazy' && !image.complete)
    await Promise.all(images.map((image) => image.decode().catch(() => undefined)))
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY)
      // One inside a closed <details> may never finish: the browser skips content it does not render.
      .filter(({ effect }) => !(effect instanceof KeyframeEffect) || effect.target?.checkVisibility())
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)))
  })
}

/** Writes a full-page screenshot when E2E_SCREENSHOTS is set. */
export async function capture(page: Page, name: string) {
  if (!process.env.E2E_SCREENSHOTS) return
  await settle(page)
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), fullPage: true })
}

/** The same checks and screenshot for a screen that is still loading, without waiting for it. */
export async function checkPending(page: Page, name: string) {
  await expect(page.locator('.vs-skeleton').first()).toHaveCSS('opacity', /^(1|0\.[5-9]\d*)$/)
  await expectNoViolations(page, name)
  if (process.env.E2E_SCREENSHOTS) await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), fullPage: true })
}

/** Fails with a readable list of rule ids and offending selectors. */
export async function expectAccessible(page: Page, name: string) {
  await settle(page)
  await expectNoViolations(page, name)
}

async function expectNoViolations(page: Page, name: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()
  const violations = results.violations.map((v) => {
    const nodes = v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', ')
    return `${v.id}: ${nodes}`
  })
  expect(violations, `${name} has accessibility violations`).toEqual([])
}

/** Accessibility check plus optional screenshot. */
export async function check(page: Page, name: string) {
  await expectAccessible(page, name)
  await capture(page, name)
}

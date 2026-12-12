import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import AxeBuilder from '@axe-core/playwright'
import { expect, type Page } from '@playwright/test'

export type Theme = 'light' | 'dark'
export const THEMES: Theme[] = ['light', 'dark']
const SCREENSHOT_DIR = join(import.meta.dirname, 'screenshots')
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

/** Applies the theme before the next page load (the app reads it before first paint). */
export async function applyTheme(page: Page, theme: Theme) {
  await page.addInitScript((value) => window.localStorage.setItem('vietstar.theme', value), theme)
}

/** Writes a full-page screenshot when E2E_SCREENSHOTS is set. */
export async function capture(page: Page, name: string) {
  if (!process.env.E2E_SCREENSHOTS) return
  mkdirSync(SCREENSHOT_DIR, { recursive: true })
  await page.screenshot({ path: join(SCREENSHOT_DIR, `${name}.png`), fullPage: true })
}

/** Fails with a readable list of rule ids and offending selectors. */
export async function expectAccessible(page: Page, name: string) {
  // Let entrance transitions settle so contrast is measured on final colors.
  await page.waitForTimeout(250)
  const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()
  const violations = results.violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 160)}`).join(', ')}`,
  )
  expect(violations, `${name} has accessibility violations`).toEqual([])
}

/** Accessibility check plus optional screenshot. */
export async function check(page: Page, name: string) {
  await expectAccessible(page, name)
  await capture(page, name)
}

import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test as base, expect, type Locator, type Page } from '@playwright/test'
import { serveBuild } from '../static-build'

/** Written by `bun run gallery:build`. */
const BUILD = join(import.meta.dirname, '../../dist/gallery/browser')
/** The time the gallery itself starts at: 20/12/2026 10:15 in Vietnam. */
const NOW = new Date('2026-12-20T03:15:00Z')

/** The page over the gallery's static build. The clock stands still, and a request to anywhere else fails the test. */
export const test = base.extend({
  page: async ({ page, baseURL }, use) => {
    const elsewhere = await serveBuild(page, BUILD, 'index.html', baseURL ?? '')
    await page.clock.setFixedTime(NOW)
    await use(page)
    expect(elsewhere, 'the gallery asks nobody else for anything').toEqual([])
  },
})

/** Opens an example and waits for it and for its fonts. */
export async function open(page: Page, path: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 900 })
  await page.goto(path)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  // Every weight and alphabet of the application's own fonts, before anything is looked at: the browser fetches each one
  // when its first letter shows, and a word then changes its width.
  const families = await page.evaluate(async () => {
    // The fallback is a font of the machine, which may not have it.
    const own = [...document.fonts].filter(({ family }) => !family.includes('Fallback'))
    const faces = await Promise.all(own.map((face) => face.load()))
    return faces.map(({ family }) => family.replaceAll('"', ''))
  })
  expect(new Set(families)).toEqual(new Set(['Be Vietnam Pro', 'Source Code Pro']))
}

export interface Tolerance {
  /** How many pixels may differ. Moving a 32 px control by one pixel changes more than 60. */
  readonly maxDiffPixels: number
  /** Why this picture may differ at all. */
  readonly why: string
}

/**
 * Compares `region` with the approved picture `name`. A difference leaves the expected, the actual and the diff picture
 * in the results, and the new picture under its own name in `candidates`, ready to be looked at and committed.
 */
export async function expectPicture(region: Locator, name: string, { maxDiffPixels, why }: Tolerance): Promise<void> {
  const info = test.info()
  const approved = info.snapshotPath(`${name}.png`, { kind: 'screenshot' })
  const candidate = join(info.project.outputDir, 'candidates', `${name}.png`)
  info.annotations.push({ type: 'tolerance', description: `${name}: ${String(maxDiffPixels)} px, ${why}` })
  if (process.env.VISUAL_PICTURES === 'skip') {
    // infra/scripts/visual-tests.ps1 sets it, and says so twice, where no browser draws as the approved pictures do.
    info.annotations.push({ type: 'not compared', description: `${name}: this system has no Playwright profile and no container runtime` })
    return
  }
  const comparing = existsSync(approved) || info.config.updateSnapshots !== 'none'
  if (!comparing) {
    if (process.platform !== 'linux' && !existsSync(dirname(approved))) {
      info.annotations.push({ type: 'not compared', description: `${name}: approved pictures are for Linux, and this system has none` })
      return
    }
    // Playwright takes no picture when there is nothing to compare it with.
    mkdirSync(dirname(candidate), { recursive: true })
    writeFileSync(candidate, await region.screenshot({ animations: 'disabled' }))
    expect.soft(null, `${name}.png has no approved picture: look at the candidate, then commit it`).not.toBeNull()
    return
  }
  // The strict colour threshold sees a light border move; the browser and the fonts are pinned, so it is not noisy.
  await expect.soft(region).toHaveScreenshot(`${name}.png`, { maxDiffPixels, threshold: 0.05 })
  const actual = info.outputPath(`${name}-actual.png`)
  if (existsSync(actual)) {
    mkdirSync(dirname(candidate), { recursive: true })
    copyFileSync(actual, candidate)
  }
}

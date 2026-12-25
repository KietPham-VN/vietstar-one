import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from '@playwright/test'

/**
 * Answers every request of the page from the build in `folder`, with `fallback` for the application's own addresses: no
 * server and no port. A request to any other origin than `origin` is refused, and noted in the list returned.
 */
export async function serveBuild(page: Page, folder: string, fallback: string, origin: string): Promise<string[]> {
  const start = join(folder, fallback)
  if (!existsSync(start)) throw new Error(`No build at ${folder}`)
  const elsewhere: string[] = []
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) {
      elsewhere.push(url.origin)
      await route.abort()
      return
    }
    const file = join(folder, decodeURIComponent(url.pathname))
    await route.fulfill({ path: existsSync(file) && statSync(file).isFile() ? file : start })
  })
  return elsewhere
}

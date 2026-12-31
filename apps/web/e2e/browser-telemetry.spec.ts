import { expect, type Page, type Request, test } from '@playwright/test'

// What a real browser reports from the built website. The stack behind these tests has no report endpoints, so they are
// answered here, and the tag that the renderer writes where an environment collects telemetry (src/telemetry-tag.ts) is
// put into the page on its way.

const ERRORS = '/api/client-errors'
const METRICS = '/api/client-metrics'
const PHONE = '0912345678'

interface Reports {
  errors: { name: string; kind?: string; route: string; release?: string; frames: string[] }[]
  metrics: {
    release: string
    device: string
    vitals: { name: string; value: number; route: string }[]
    calls: { method: string; status: string }[]
  }[]
  /** Everything that was sent, its headers included, as text. */
  sent: string[]
}

async function collect(page: Page, telemetry: boolean): Promise<Reports> {
  const reports: Reports = { errors: [], metrics: [], sent: [] }
  const keep = (request: Request, into: unknown[]) => {
    const body = request.postData() ?? ''
    reports.sent.push(`${request.url()} ${body} ${JSON.stringify(request.headers())}`)
    into.push(JSON.parse(body))
  }
  await page.route(`**${ERRORS}`, async (route) => {
    keep(route.request(), reports.errors)
    await route.fulfill({ status: 204 })
  })
  await page.route(`**${METRICS}`, async (route) => {
    keep(route.request(), reports.metrics)
    await route.fulfill({ status: 204 })
  })
  if (telemetry) {
    await page.route(
      (url) => /^\/(products.*|contact)?$/.test(url.pathname),
      async (route) => {
        if (route.request().resourceType() !== 'document') return route.fallback()
        const response = await route.fetch()
        const tag = '<meta name="vietstar-telemetry" content="1;sha-1a2b3c4">'
        return route.fulfill({ response, body: (await response.text()).replace('</head>', `${tag}</head>`) })
      },
    )
  }
  return reports
}

/** Makes the page report, as when it is left. In place, since Playwright does not see a request sent while a page unloads. */
const hide = (page: Page) =>
  page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  })

const scripts = (page: Page) =>
  page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map((entry) => entry.name)
      .filter((name) => name.endsWith('.js')),
  )

test('a script that does not load is reported as one, and a retry does not hide the next defect @website', async ({ page }) => {
  const reports = await collect(page, true)
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  const loaded = new Set((await scripts(page)).map((url) => new URL(url).pathname))

  // The next page's script fails once, as after a deployment; the application then opens the page's address itself.
  let failed = 0
  await page.route('**/chunk-*.js', (route) => {
    if (failed > 0 || loaded.has(new URL(route.request().url()).pathname)) return route.fallback()
    failed++
    return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' })
  })
  // Playwright can miss a request of a page that is being left, though the server gets it: the next page waits for it.
  await page.route('**/contact', async (route) => {
    await expect.poll(() => reports.errors.length).toBe(1)
    await route.fallback()
  })
  await page.getByRole('link', { name: 'Liên hệ' }).first().click()
  await expect(page).toHaveURL(/\/contact$/)
  // The heading is the server's: only once its markup is taken over has the router opened the page and knows its route.
  await expect(page.locator('[ngh]'), 'the application has hydrated the page').toHaveCount(0)
  await expect.poll(() => reports.errors.length).toBe(1)
  expect(failed).toBe(1)
  expect(reports.errors[0]).toMatchObject({ name: 'TypeError', kind: 'chunk', release: 'sha-1a2b3c4' })

  // Another error of the same class on the same page, which quotes what somebody typed.
  await page.evaluate((typed) => {
    setTimeout(() => {
      throw new TypeError(`${typed} is not valid`)
    })
  }, PHONE)
  await expect.poll(() => reports.errors.length).toBe(2)
  expect(reports.errors[1]).toMatchObject({ name: 'TypeError', route: '/contact' })
  expect(reports.errors[1]).not.toHaveProperty('kind')
  expect(reports.sent.join('\n')).not.toContain(PHONE)
})

test('a page view reports its vitals with the route they belong to, and nothing of its address @website', async ({ page }) => {
  const reports = await collect(page, true)
  const refusals: string[] = []
  page.on('console', (message) => {
    if (message.text().includes('Content Security Policy')) refusals.push(message.text())
  })
  await page.goto(`/products?q=${PHONE}&token=synthetic`)
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect.poll(async () => (await scripts(page)).length).toBeGreaterThan(0)
  await page.waitForLoadState('networkidle')
  await page.getByRole('link', { name: 'Liên hệ' }).first().click()
  await expect(page).toHaveURL(/\/contact$/)
  // The browser tells of the click only after the next paint, and web-vitals reads it when the page is idle.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        new PerformanceObserver((_entries, observer) => {
          observer.disconnect()
          requestIdleCallback(() => {
            resolve()
          })
        }).observe({ type: 'first-input', buffered: true })
      }),
  )
  await hide(page)

  await expect
    .poll(() => reports.metrics.flatMap((report) => report.vitals.map((vital) => vital.name)).toSorted((a, b) => a.localeCompare(b)))
    .toEqual(['CLS', 'INP', 'LCP'])
  const vitals = reports.metrics.flatMap((report) => report.vitals)
  expect(vitals.find((vital) => vital.name === 'LCP')).toMatchObject({ route: '/products' })
  expect(vitals.find((vital) => vital.name === 'LCP')?.value).toBeGreaterThan(0)
  for (const report of reports.metrics) expect(report).toMatchObject({ release: 'sha-1a2b3c4', device: 'desktop' })
  for (const secret of [PHONE, 'synthetic', 'token', 'http://127.0.0.1/products']) expect(reports.sent.join('\n')).not.toContain(secret)
  // The address stays out of the header too, and the server still learns the site it checks.
  for (const text of reports.sent) {
    expect(text).not.toContain('"referer"')
    expect(text).toContain(`"origin":"${new URL(page.url()).origin}"`)
  }
  expect(refusals).toEqual([])
})

test('a call that fails is reported with its method and status @website', async ({ page }) => {
  const reports = await collect(page, true)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  await page.route('**/vietstar.catalog.v1.PublicCatalogService/*', (route) => route.abort('connectionfailed'))
  await page.getByRole('link', { name: 'Sản phẩm' }).first().click()
  await expect.poll(() => reports.metrics.flatMap((report) => report.calls).length).toBeGreaterThan(0)
  expect(reports.metrics.flatMap((report) => report.calls)[0]).toEqual({
    method: 'vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts',
    status: 'Unknown',
  })
})

test('without the tag nothing is measured and no code for it is loaded @website', async ({ page }) => {
  const reports = await collect(page, false)
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const before = await scripts(page)
  await hide(page)
  // A request sent after it has arrived, so a report would have too.
  await page.evaluate((url) => fetch(url, { method: 'POST', body: '{}' }), ERRORS)
  expect(reports.errors).toHaveLength(1)
  expect(reports.metrics).toEqual([])
  // The measuring code is the only chunk that names the vitals' observers.
  for (const url of before) expect(await (await page.request.get(url)).text(), url).not.toContain('largest-contentful-paint')
})

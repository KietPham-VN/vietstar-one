import type { Locator, Page } from '@playwright/test'
import { LeadService } from '@vietstar/api-client/catalog/leads'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { capture, checkPending, expectAccessible } from './a11y'
import { type HeldRpc, holdRpc } from './held-rpc'
import { expect, test } from './support'
import { BRANCHES, FIGURES, LEADS, MOVEMENTS, STOCK } from './synthetic-answers'

// While the figures, the leads and the stock load (issue #117): the page keeps its header and filters where they are
// and waits in the layout the data takes. The answers are synthetic and held until the test releases them; the time a
// slow answer takes passes on the page's clock.

/** The figures of a day with `count` orders; none leaves nothing of the day at all. */
const dayOf = (count: number) => {
  const [first] = FIGURES.figures.bookings
  const bookings = Array.from({ length: count }, (_, i) => ({ ...first, orderId: `o-${String(i)}`, number: BigInt(i + 1), ticket: i + 1 }))
  const drawer = count === 0 ? { drawerEntries: [], expectedDrawerCashVnd: undefined } : {}
  return { figures: { ...FIGURES.figures, bookings, ...drawer } }
}

const noPageScroll = () => document.documentElement.scrollWidth <= window.innerWidth
/** A phone, a tablet, both sides of the breakpoint of the leads and of the report, and a laptop. */
const WIDTHS = [390, 1024, 1279, 1280, 1363]

interface Screen {
  name: string
  path: string
  /** The answers the page waits for, in the order it asks. */
  hold: (page: Page) => Promise<HeldRpc[]>
  /** What must not move from the first moment to the last. */
  fixed: (page: Page) => Locator[]
  /** Visible once everything is there. */
  loaded: (page: Page) => Locator
}

const heading = (page: Page) => page.getByRole('heading', { level: 1 })
const SCREENS: Screen[] = [
  {
    name: 'figures',
    path: '/operations/figures?branch=E2E-A&date=2026-12-20',
    hold: async (page) => [
      await holdRpc(page, BranchService.method.listBranches, BRANCHES),
      await holdRpc(page, ReportService.method.getDailyFigures, FIGURES),
    ],
    fixed: (page) => [heading(page), page.getByLabel('Chi nhánh', { exact: true }), page.getByLabel('Ngày kinh doanh')],
    loaded: (page) => page.locator('[data-figure="gross-sales"]'),
  },
  {
    name: 'leads',
    path: '/admin/leads',
    hold: async (page) => [await holdRpc(page, LeadService.method.listLeads, LEADS)],
    fixed: (page) =>
      page.viewportSize()?.width === 390
        ? [heading(page), page.getByRole('button', { name: 'Bộ lọc', exact: true })]
        : [heading(page), page.getByLabel('Zalo', { exact: true }), page.getByLabel('Liên hệ', { exact: true })],
    loaded: (page) => page.getByText('Khách thử 3', { exact: true }),
  },
  {
    name: 'stock',
    path: '/operations/stock?branch=E2E-A',
    hold: async (page) => [
      await holdRpc(page, BranchService.method.listBranches, BRANCHES),
      await holdRpc(page, InventoryService.method.listStockBalances, { balances: STOCK }),
      await holdRpc(page, InventoryService.method.listStockMovements, MOVEMENTS),
    ],
    fixed: (page) => [
      heading(page),
      page.getByLabel('Chi nhánh', { exact: true }),
      page.getByRole('heading', { name: 'Tồn kho hiện tại' }),
    ],
    loaded: (page) => page.getByRole('table', { name: 'Lịch sử kho' }),
  },
]

const boxes = (locators: Locator[]) => Promise.all(locators.map((locator) => locator.boundingBox()))
const frame = (page: Page) => page.locator('vs-loading-frame').first()

/** Notes every generic loader the page shows, however briefly: `window.loaders` holds their selectors. */
async function watchLoaders(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen = new Set<string>()
    Object.assign(window, { loaders: seen })
    new MutationObserver(() => {
      const shown = document.querySelector('vs-figures-page, vs-leads-page, vs-stock-page')
      for (const loader of ['.vs-spinner', 'vs-loading-state', 'vs-table-skeleton']) if (shown?.querySelector(loader)) seen.add(loader)
    }).observe(document, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => [...(window as unknown as { loaders: Set<string> }).loaders])
}

/** Opens the screen at `width` with every answer held. */
async function open(page: Page, screen: Screen, width: number): Promise<HeldRpc[]> {
  await page.unrouteAll({ behavior: 'ignoreErrors' })
  await page.setViewportSize({ width, height: 900 })
  const held = await screen.hold(page)
  await page.goto(screen.path)
  await expect(frame(page)).toBeVisible()
  return held
}

/** One load of the screen, each answer `wait` ms after it was asked for: nothing fixed moves and nothing overflows. */
async function load(page: Page, screen: Screen, width: number, wait: number): Promise<void> {
  const name = `${screen.name}-${String(width)}`
  const held = await open(page, screen, width)
  const before = await boxes(screen.fixed(page))
  expect(before).not.toContain(null)
  const steady = async (when: string) => {
    expect(await boxes(screen.fixed(page)), `${name} keeps its place ${when}`).toEqual(before)
    expect(await page.evaluate(noPageScroll), `${name} fits ${when}`).toBe(true)
  }
  for (const [index, answer] of held.entries()) {
    await expect.poll(answer.calls).toBe(1)
    await page.clock.runFor(wait)
    await expect(frame(page)).toBeVisible()
    await steady(`while it waits for answer ${String(index + 1)}`)
    if (wait === 2_000) await expect(frame(page).getByRole('status')).toHaveText(/^Đang tải .+…$/)
    if (wait === 2_000 && index === 0) await checkPending(page, `loading-${name}-pending`)
    answer.release()
  }
  await expect(screen.loaded(page)).toBeVisible()
  await expect(page.locator('vs-loading-frame')).toHaveCount(0)
  await steady('once loaded')
  expect(held.map((answer) => answer.calls())).toEqual(held.map(() => 1))
}

for (const screen of SCREENS) {
  test(`the ${screen.name} page waits in its own layout and nothing above the data moves`, async ({ adminPage: page }) => {
    test.setTimeout(180_000)
    const loaders = await watchLoaders(page)
    await page.clock.install()
    for (const width of WIDTHS) {
      // Every wait on a phone and a laptop; the breakpoints with the slow one.
      for (const wait of width === 390 || width === 1363 ? [0, 300, 2_000] : [2_000]) {
        await load(page, screen, width, wait)
        expect(await loaders()).toEqual([])
      }
      await capture(page, `loading-${screen.name}-${String(width)}-loaded`)
      await expectAccessible(page, `${screen.name} loaded`)
    }
  })

  test(`the ${screen.name} page says when an answer fails and asks only for that one again`, async ({ adminPage: page }) => {
    for (const width of [390, 1363]) {
      const held = await open(page, screen, width)
      const before = await boxes(screen.fixed(page))
      const last = held.at(-1)
      for (const answer of held) answer.release(answer === last ? 'failed' : 'answered')
      await expect(page.getByRole('alert')).toContainText('Không thể tải dữ liệu')
      expect(await boxes(screen.fixed(page))).toEqual(before)
      last?.release()
      await page.getByRole('button', { name: 'Thử lại' }).click()
      await expect(screen.loaded(page)).toBeVisible()
      expect(held.map((answer) => answer.calls())).toEqual(held.map((answer) => (answer === last ? 2 : 1)))
    }
  })
}

test('the report waits with its cards in place and without a value of its own', async ({ adminPage: page }) => {
  const [screen] = SCREENS
  if (!screen) throw new Error('no figures screen')
  for (const width of WIDTHS) {
    const held = await open(page, screen, width)
    // Each total of the day, the chart and the section of what holds now.
    const parts = () => page.locator('[aria-labelledby="figures-day"] dl > div, vs-figure-flow').all()
    const before = await boxes(await parts())
    expect(before).toHaveLength(4)
    // No number but the day asked for; no bar, tab or button.
    expect((await page.locator('vs-figure-report').innerText()).replace('20/12/2026', '')).not.toMatch(/\d/)
    await expect(page.locator('vs-figure-report').locator('.bg-primary, button, a, [role="tab"]')).toHaveCount(0)
    for (const answer of held) answer.release()
    await expect(screen.loaded(page)).toHaveText('58.000')
    expect(await boxes(await parts()), `the cards keep their place at ${String(width)} px`).toEqual(before)
  }
})

test('what holds now keeps its place below a day with few transactions or none', async ({ adminPage: page }) => {
  const [screen] = SCREENS
  if (!screen) throw new Error('no figures screen')
  for (const [name, answer, widths] of [
    ['three orders', FIGURES, WIDTHS],
    // Below 1280 px the note on a day without transactions stands above the rest.
    ['an empty day', dayOf(0), [1280, 1363]],
  ] as const) {
    for (const width of widths) {
      const [branches] = await open(page, screen, width)
      const figures = await holdRpc(page, ReportService.method.getDailyFigures, answer)
      // Below the title of the page, since choosing a list can scroll.
      const place = async () => {
        const [title, now] = await boxes([heading(page), page.getByRole('heading', { name: 'Hiện tại', exact: true, includeHidden: true })])
        if (!title || !now) throw new Error('no headings')
        return now.y - title.y
      }
      const before = await place()
      branches?.release()
      figures.release()
      await expect(screen.loaded(page)).toBeVisible()
      expect(await place(), `${name} at ${String(width)} px`).toBe(before)
      // Nor when another list of the day is chosen.
      await page.getByRole('tab', { name: /^Món đã giao/ }).click()
      await expect(page.locator('[data-figure-lines="served"]')).toBeVisible()
      expect(await place(), `${name} at ${String(width)} px, another list`).toBe(before)
    }
  }
})

/**
 * The heights of the day's list and of the chart's card, and where the rest of the report is on the page, once that
 * stood still for five frames: the tabs measure themselves after they are drawn.
 */
const dayLayout = (page: Page) =>
  page.evaluate(async () => {
    const box = (element: Element | null | undefined) => {
      if (!element) throw new Error('a part of the report is missing')
      return element.getBoundingClientRect()
    }
    const read = () => ({
      list: box(document.querySelector('[aria-labelledby="figures-day"] :is([data-placeholder="transactions"], nz-tabs)')?.parentElement)
        .height,
      chart: box(document.querySelector('vs-figure-flow')?.closest('vs-panel')).height,
      title: box(document.querySelector('main h1')).top + scrollY,
      now: box(document.querySelector('#figures-now')).top + scrollY,
      end: document.documentElement.scrollHeight,
    })
    let last = read()
    let still = 0
    while (still < 5) {
      await new Promise((resolve) => requestAnimationFrame(resolve))
      const next = read()
      still = JSON.stringify(next) === JSON.stringify(last) ? still + 1 : 0
      last = next
    }
    return last
  })

test('a day of any length moves what holds now by its own content only, and the end of the page with it', async ({ adminPage: page }) => {
  const [screen] = SCREENS
  if (!screen) throw new Error('no figures screen')
  test.setTimeout(120_000)
  for (const width of [390, 768, 1279, 1280, 1440]) {
    const ends: number[] = []
    for (const [count, least, most] of [
      // The note on a day without transactions: two lines of 16 px and as much below them, 48 px; a third line is too much.
      [0, 0, 52],
      // Up to four transactions fit in the place kept for them.
      [3, 0, 0],
      [40, 1_000, 1_300],
    ] as const) {
      const [branches] = await open(page, screen, width)
      const figures = await holdRpc(page, ReportService.method.getDailyFigures, dayOf(count))
      const before = await dayLayout(page)
      branches?.release()
      figures.release()
      await expect(screen.loaded(page)).toBeVisible()
      await expect(page.locator('vs-loading-frame')).toHaveCount(0)
      const after = await dayLayout(page)
      const name = `${String(count)} orders at ${String(width)} px`
      expect(after.title, name).toBe(before.title)
      // The chart stands above the list below 1280 px, beside it from there on.
      const grown = after.list - before.list + (width < 1280 ? after.chart - before.chart : 0)
      expect(after.now - before.now, `"Hiện tại", ${name}`).toBeCloseTo(grown, 1)
      expect(grown, name).toBeGreaterThanOrEqual(least)
      expect(grown, name).toBeLessThanOrEqual(most)
      // What is below that heading is as tall as its data, which no placeholder knows: within a row of the stock (40 px,
      // and a few for how its text is drawn), never two.
      expect(Math.abs(after.end - after.now - (before.end - before.now)), `the end of the page, ${name}`).toBeLessThanOrEqual(44)
      ends.push(after.end - after.now)
    }
    // The page's height is a whole number of pixels, the heading's place need not be.
    expect(
      Math.abs((ends[2] ?? Number.NaN) - (ends[1] ?? Number.NaN)),
      `the end below "Hiện tại" at ${String(width)} px, 40 orders as 3`,
    ).toBeLessThanOrEqual(1)
  }
})

test('the leads wait as the table or the cards they become, on both sides of 1280 px', async ({ adminPage: page }) => {
  const screen = SCREENS.find(({ name }) => name === 'leads')
  if (!screen) throw new Error('no leads screen')
  const headers = ['Gửi lúc', 'Khách', 'Số điện thoại', 'Nhu cầu', 'Zalo', 'Liên hệ', 'Thông tin thêm']
  for (const width of WIDTHS) {
    const stacked = width < 1280
    const [leads] = await open(page, screen, width)
    await expect(frame(page).locator('th')).toHaveText(stacked ? [] : headers)
    await expect(frame(page).locator('[data-placeholder="lead"]')).toHaveCount(stacked ? 3 : 0)
    const row = stacked ? '[data-placeholder="lead"]' : 'tbody tr'
    const waiting = await frame(page).locator(row).first().boundingBox()
    leads?.release()
    const list = stacked
      ? page.getByRole('list', { name: 'Khách để lại số' }).getByRole('listitem')
      : page.getByRole('table', { name: 'Khách để lại số' }).locator('tbody tr')
    await expect(list).toHaveCount(3)
    if (!stacked) await expect(page.getByRole('columnheader')).toHaveText(headers)
    const shown = await list.first().boundingBox()
    // The first lead starts where its placeholder did.
    expect([shown?.x, shown?.y, shown?.width]).toEqual([waiting?.x, waiting?.y, waiting?.width])
    if (!stacked) expect(shown?.height).toBe(waiting?.height)
  }
})

test('the filters of the stock history can be used while the stock loads', async ({ adminPage: page }) => {
  const screen = SCREENS.find(({ name }) => name === 'stock')
  if (!screen) throw new Error('no stock screen')
  const [branches, balances, movements] = await open(page, screen, 1363)
  await expect(page.getByLabel('Chi nhánh', { exact: true })).toBeDisabled()
  await page.getByLabel('Loại', { exact: true }).selectOption('Nhập kho')
  await expect(page).toHaveURL(/type=receipt/)
  branches?.release()
  await expect(page.getByLabel('Chi nhánh', { exact: true })).toHaveValue('E2E-A')
  balances?.release()
  // The balances show while the history still waits, with the filter chosen before.
  await expect(page.getByRole('table', { name: 'Tồn kho hiện tại' })).toBeVisible()
  await expect(page.locator('vs-stock-movements vs-loading-frame')).toBeVisible()
  await expect(page.getByLabel('Loại', { exact: true })).toHaveValue('receipt')
  const history = page.locator('vs-stock-movements')
  const header = () => history.locator('thead th').first().boundingBox()
  const row = () => history.locator('tbody tr').first().boundingBox()
  const placeholders = [await header(), await row()].map((box) => box?.height)
  const filters = [page.getByLabel('Nguyên liệu', { exact: true }), page.getByLabel('Loại', { exact: true })]
  const before = await boxes(filters)
  movements?.release()
  await expect(screen.loaded(page)).toBeVisible()
  expect(await boxes(filters)).toEqual(before)
  expect([await header(), await row()].map((box) => box?.height)).toEqual(placeholders)
})

test('a long wait is explained, and asking again repeats only that request', async ({ adminPage: page }) => {
  const [screen] = SCREENS
  if (!screen) throw new Error('no figures screen')
  await page.clock.install()
  const [branches, figures] = await open(page, screen, 390)
  branches?.release()
  await expect.poll(() => figures?.calls()).toBe(1)
  await page.clock.runFor(8_000)
  await expect(frame(page).getByRole('status')).toContainText('Máy chủ phản hồi lâu hơn thường lệ')
  const again = page.getByRole('button', { name: 'Tải lại' })
  await checkPending(page, 'loading-figures-long')
  await again.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => figures?.calls()).toBe(2)
  await expect(again).toBeFocused()
  figures?.release()
  await expect(screen.loaded(page)).toHaveText('58.000')
  expect(branches?.calls()).toBe(1)
})

test('the placeholders appear after a moment, and stand still with reduced motion', async ({ adminPage: page }) => {
  const screen = SCREENS.find(({ name }) => name === 'leads')
  if (!screen) throw new Error('no leads screen')
  await open(page, screen, 1363)
  const bar = frame(page).locator('.vs-skeleton').first()
  const timings = () =>
    bar.evaluate((element) =>
      element
        .getAnimations()
        .map((animation) => animation.effect?.getComputedTiming())
        .map((timing) => timing?.delay),
    )
  // The space is there at once, the bar 300 ms later: an answer that is there by then never flashes one.
  expect(await timings()).toContain(300)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect
    .poll(() => page.evaluate(() => document.getAnimations().filter((animation) => animation.playState === 'running').length))
    .toBe(0)
  await expect(bar).toHaveCSS('opacity', '1')
})

import { cpus, platform, release } from 'node:os'
import { join } from 'node:path'
import { type Browser, expect, type Page, type Route, test } from '@playwright/test'
import { LeadService, ZaloStatus } from '@vietstar/api-client/catalog/leads'
import { ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { UserService } from '@vietstar/api-client/identity/users'
import { BranchService } from '@vietstar/api-client/operations/branches'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { P } from '../../src/app/core/identity/permissions'
import { type HeldRpc, holdRpc } from '../held-rpc'
import { serveBuild } from '../static-build'
import { BRANCHES, FIGURES, LEADS } from '../synthetic-answers'
import { type Measure, measure, type Target } from './recorder'
import { unfold } from '../side-menu'

/** The build to measure (`dist/web/browser` of a checkout), so that two versions run the same script. */
const BUILD = process.env.MEASURE_BUILD ?? join(import.meta.dirname, '../../dist/web/browser')
const RUNS = Number(process.env.MEASURE_RUNS ?? '9')
/** How long the slow answers take. */
const DELAY_MS = 500
const RETRY = 'main [role="alert"] button, main vs-error-state button'

interface Destination extends Target {
  readonly link: string
  /** The answers the page needs, in the order it asks; the last one is the one that fails. */
  readonly hold: (page: Page) => Promise<HeldRpc[]>
}

const DESTINATIONS: readonly Destination[] = [
  {
    link: 'Doanh thu trong ngày',
    title: 'Doanh thu trong ngày',
    usable: '[data-figure="gross-sales"]',
    controls: ['main h1', 'main select', 'main input'],
    hold: async (page) => [
      await holdRpc(page, BranchService.method.listBranches, BRANCHES),
      await holdRpc(page, ReportService.method.getDailyFigures, FIGURES),
    ],
  },
  {
    link: 'Khách để lại số',
    title: 'Khách để lại số',
    usable: 'main a[href^="https://zalo.me/"]',
    controls: ['main h1', 'main #leads-zalo', 'main #leads-contacted'],
    hold: async (page) => [await holdRpc(page, LeadService.method.listLeads, LEADS)],
  },
]

/** Signed in on the list of users, with every answer invented. */
async function start(browser: Browser, reducedMotion: 'reduce' | 'no-preference'): Promise<Page> {
  const page = await browser.newPage({ reducedMotion })
  await serveBuild(page, BUILD, 'index.csr.html', 'https://staff.test')
  const user = { id: 'u-1', username: 'nhanvien.mau', displayName: 'Nhân viên Mẫu', status: UserStatus.ACTIVE, version: 1n }
  const permissions = Object.values(P).map((code) => ({ code, scope: { kind: ScopeKind.GLOBAL } }))
  const session = await holdRpc(page, AuthService.method.getCurrentUser, { user, permissions })
  const users = await holdRpc(page, UserService.method.listUsers, { users: [user] })
  session.release()
  users.release()
  await page.goto('/admin/users')
  await expect(page.getByRole('table')).toBeVisible()
  await unfold(page.getByRole('navigation', { name: 'Điều hướng chính' }))
  return page
}

const link = (page: Page, name: string) => page.getByRole('navigation', { name: 'Điều hướng chính' }).getByRole('link', { name })
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds))

/** Releases each held answer `DELAY_MS` after the page asked for it. */
async function answerLate(answers: readonly HeldRpc[]): Promise<void> {
  for (const answer of answers) {
    while (answer.calls() === 0) await wait(5)
    await wait(DELAY_MS)
    answer.release()
  }
}

/** Visits the destination once, so its code is there, and goes back to the list. */
async function visit(page: Page, target: Destination): Promise<void> {
  for (const answer of await target.hold(page)) answer.release()
  await link(page, target.link).click()
  await expect(page.locator(target.usable).first()).toBeVisible()
  await link(page, 'Người dùng').click()
  await expect(page.getByRole('heading', { level: 1, name: 'Người dùng' })).toBeVisible()
}

const open = (page: Page, target: Destination) => () => link(page, target.link).click()

async function cached(page: Page, target: Destination): Promise<Measure> {
  await visit(page, target)
  return measure(page, target, open(page, target), Promise.resolve())
}

async function slowCode(page: Page, target: Destination): Promise<Measure> {
  for (const answer of await target.hold(page)) answer.release()
  await page.waitForLoadState('networkidle')
  await page.route(/\/chunk-[\w-]+\.js$/, async (route: Route) => {
    await wait(DELAY_MS)
    await route.fallback()
  })
  return measure(page, target, open(page, target), Promise.resolve())
}

async function slowData(page: Page, target: Destination): Promise<Measure> {
  await visit(page, target)
  const answers = await target.hold(page)
  return measure(page, target, open(page, target), answerLate(answers))
}

/** The page opens and its answer fails; the content is then the button that asks again. */
async function failed(page: Page, target: Destination): Promise<Measure> {
  await visit(page, target)
  const answers = await target.hold(page)
  for (const answer of answers) answer.release(answer === answers.at(-1) ? 'failed' : 'answered')
  return measure(page, { ...target, usable: RETRY }, open(page, target), Promise.resolve())
}

const [first] = LEADS.leads
const NEW_LEAD = { ...LEADS.leads[1], id: 'l-9', phone: '0900000009' }
const NEW_LEAD_SHOWN = 'main a[href*="900000009"]'

/** The leads, loaded; every later request for them is answered late, with a new lead. */
async function loadedLeads(page: Page, target: Destination): Promise<HeldRpc> {
  for (const answer of await target.hold(page)) answer.release()
  await link(page, target.link).click()
  await expect(page.locator(target.usable)).toHaveCount(LEADS.leads.length)
  return holdRpc(page, LeadService.method.listLeads, { leads: [...LEADS.leads, NEW_LEAD] })
}

async function filtered(page: Page, target: Destination): Promise<Measure> {
  const answer = await loadedLeads(page, target)
  const choose = () => page.locator('#leads-contacted').selectOption('no')
  return measure(page, { ...target, usable: NEW_LEAD_SHOWN }, choose, answerLate([answer]))
}

/** A saved mark asks for the same list again: the leads shown stay, so they count among what must not move. */
async function refreshed(page: Page, target: Destination): Promise<Measure> {
  const answer = await loadedLeads(page, target)
  const saved = await holdRpc(page, LeadService.method.updateLead, { lead: { ...first, zalo: ZaloStatus.FOUND, version: 2n } })
  saved.release()
  const controls = [...target.controls, target.usable]
  const mark = () => page.locator('main tbody select').first().selectOption({ index: 1 })
  return measure(page, { ...target, controls, usable: NEW_LEAD_SHOWN }, mark, answerLate([answer]))
}

async function retried(page: Page, target: Destination): Promise<Measure> {
  await failed(page, target)
  const answers = await target.hold(page)
  const last = answers.pop()
  for (const answer of answers) answer.release()
  const again = () => page.getByRole('button', { name: 'Thử lại' }).click()
  return measure(page, target, again, answerLate(last ? [last] : []))
}

const SCENARIOS = [
  { name: 'cached route, answer at once', run: cached },
  { name: `code ${String(DELAY_MS)} ms late`, run: slowCode },
  { name: `code ${String(DELAY_MS)} ms late, reduced motion`, run: slowCode, reducedMotion: 'reduce' },
  { name: `each answer ${String(DELAY_MS)} ms late`, run: slowData },
  { name: 'answer fails', run: failed },
  { name: `retry, answer ${String(DELAY_MS)} ms late`, run: retried },
  { name: `other filter, answer ${String(DELAY_MS)} ms late`, run: filtered, only: 'Khách để lại số' },
  { name: `same list again after a save, answer ${String(DELAY_MS)} ms late`, run: refreshed, only: 'Khách để lại số' },
] as const

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? (sorted[middle] ?? NaN) : ((sorted[middle - 1] ?? NaN) + (sorted[middle] ?? NaN)) / 2
}

test('navigation', async ({ browser }) => {
  const rows: string[] = []
  for (const target of DESTINATIONS) {
    for (const scenario of SCENARIOS) {
      if ('only' in scenario && scenario.only !== target.title) continue
      const runs: Measure[] = []
      while (runs.length < RUNS) {
        const page = await start(browser, 'reducedMotion' in scenario ? scenario.reducedMotion : 'no-preference')
        runs.push(await scenario.run(page, target))
        await page.close()
      }
      const middle = (key: keyof Measure) => String(Math.round(median(runs.map((run) => run[key]))))
      const all = runs.map((run) => Math.round(run.feedback))
      rows.push(
        `| ${target.title} | ${scenario.name} | ${middle('feedback')} (${String(Math.min(...all))}–${String(Math.max(...all))}) | ${middle('usable')} | ${middle('moved')} | ${middle('gone')} | ${middle('jump')} |`,
      )
    }
  }
  const [cpu] = cpus()
  console.log(`
${BUILD}
Chromium ${browser.version()}, ${platform()} ${release()}, ${cpu?.model.trim() ?? 'unknown processor'}, medians of ${String(RUNS)} runs

| Page | Case | Click to first feedback, ms (range) | Click to usable content, ms | Title and filters moved, px | Went away again | Page height jumps, px |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
${rows.join('\n')}
`)
})

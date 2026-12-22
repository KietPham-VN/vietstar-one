// First view of public pages in Chromium with an empty cache: requests, transferred bytes by kind, first and largest
// contentful paint with the parts of the latter (time to first byte, the delay before its resource is requested, the
// time it takes to arrive, the delay before it is painted), cumulative layout shift, blocking time and script time,
// then the same page again with the cache the first view left. Medians over PERF_RUNS runs per page, as JSON.
//
//   node scripts/perf/first-view.ts
//
// PERF_PROFILE: phone-slow (default: a 412 px phone on Lighthouse's mobile profile, 150 ms round trip, 1.6 Mbit/s
// down, CPU slowed four times), phone (the same phone, nothing slowed) or desktop (1350 x 940, nothing slowed).
// PERF_URL (https://bench.candidate.vietstar.test:18444), PERF_ADDRESS (127.0.0.1), PERF_PAGES (comma-separated
// paths), PERF_RUNS (5), PERF_ACCEPT_ENCODING (overrides the browser's header, e.g. identity), PERF_CLICK (a CSS
// selector clicked after the load, to time one interaction), PERF_WATERFALL=1 (the last run's requests in order),
// PERF_SCRIPTS=1 (main-thread time compiling and evaluating each script file, from a trace of the last run; parsing
// on a background thread while the file streams in is not counted),
// PERF_LABEL, PERF_OUT (a file). Needs the Playwright browser of the web tests
// (`bun run --filter @vietstar/web e2e:browsers`).
import { chromium } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const origin = new URL(process.env.PERF_URL ?? 'https://bench.candidate.vietstar.test:18444')
const address = process.env.PERF_ADDRESS ?? '127.0.0.1'
const pages = (process.env.PERF_PAGES ?? '/,/products').split(',')
const runs = Number(process.env.PERF_RUNS ?? 5)
const acceptEncoding = process.env.PERF_ACCEPT_ENCODING
const profile = process.env.PERF_PROFILE ?? 'phone-slow'
if (!['phone-slow', 'phone', 'desktop'].includes(profile)) throw new Error('PERF_PROFILE is phone-slow, phone or desktop')
const click = process.env.PERF_CLICK
const waterfall = process.env.PERF_WATERFALL === '1'
const scripts = process.env.PERF_SCRIPTS === '1'

interface Fetched { path: string; kind: string; priority: string; startMs: number; endMs: number; bytes: number }
interface Timing {
  fcp: number
  lcp: number
  lcpElement: string
  cls: number
  /** The parts of the largest contentful paint; the two middle ones are zero when its element is text. */
  ttfb: number
  loadDelay: number
  loadDuration: number
  renderDelay: number
  /** Time of main-thread tasks beyond their first 50 ms, from the first contentful paint on. */
  blocking: number
  /** The slowest interaction seen (the click of PERF_CLICK), input delay to next paint; zero without one. */
  interaction: number
}
interface View extends Timing {
  requests: number
  bytes: number
  byKind: Record<string, number>
  /** Seconds the page spent running scripts, from the browser's own counters. */
  scriptSeconds: number
  fetched: Fetched[]
  /** Milliseconds of compiling and evaluating per script file; empty unless traced. */
  scriptCost: Record<string, number>
  /** The same page loaded again in the same browser profile. */
  repeat: { requests: number; bytes: number; lcp: number }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return (sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : sorted[middle]) ?? 0
}

const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${origin.hostname} ${address}`] })

async function view(path: string, traced: boolean): Promise<View> {
  // A new context each time: nothing cached, as on a first visit. The certificate is the bench stack's internal CA.
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    ...(profile === 'desktop' ? { viewport: { width: 1350, height: 940 } } : { viewport: { width: 412, height: 823 }, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true }),
    ...(acceptEncoding ? { extraHTTPHeaders: { 'Accept-Encoding': acceptEncoding } } : {}),
  })
  const page = await context.newPage()
  const session = await context.newCDPSession(page)
  await session.send('Network.enable')
  await session.send('Performance.enable')
  if (profile === 'phone-slow') {
    await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 })
    await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  }
  const started = new Map<string, { path: string; priority: string; at: number; kind: string }>()
  let fetched: Fetched[] = []
  let byKind: Record<string, number> = {}
  let requests = 0
  let bytes = 0
  let origin0 = 0
  session.on('Network.requestWillBeSent', (event) => {
    requests++
    if (origin0 === 0) origin0 = event.timestamp
    started.set(event.requestId, { path: new URL(event.request.url).pathname, priority: event.request.initialPriority, at: event.timestamp, kind: 'Other' })
  })
  session.on('Network.responseReceived', (event) => {
    const one = started.get(event.requestId)
    if (one) one.kind = event.type
  })
  session.on('Network.loadingFinished', (event) => {
    const one = started.get(event.requestId)
    const kind = one?.kind ?? 'Other'
    bytes += event.encodedDataLength
    byKind[kind] = (byKind[kind] ?? 0) + event.encodedDataLength
    if (one) fetched.push({ path: one.path, kind, priority: one.priority, startMs: Math.round((one.at - origin0) * 1000), endMs: Math.round((event.timestamp - origin0) * 1000), bytes: event.encodedDataLength })
  })
  await page.addInitScript(() => {
    const seen = { lcp: 0, lcpElement: '', lcpUrl: '', cls: 0, blocking: 0, interaction: 0 }
    Object.assign(window, { __firstView: seen })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { element?: Element; url?: string })[]) {
        seen.lcp = entry.startTime
        seen.lcpUrl = entry.url ?? ''
        seen.lcpElement = `${entry.element?.tagName.toLowerCase() ?? '?'}${entry.url ? ` ${new URL(entry.url).pathname}` : ''}`
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!entry.hadRecentInput) seen.cls += entry.value
      }
    }).observe({ type: 'layout-shift', buffered: true })
    new PerformanceObserver((list) => {
      const painted = performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0
      for (const entry of list.getEntries()) {
        if (entry.startTime + entry.duration > painted) seen.blocking += Math.max(0, entry.duration - 50)
      }
    }).observe({ type: 'longtask', buffered: true })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { interactionId?: number })[]) {
        if (entry.interactionId) seen.interaction = Math.max(seen.interaction, entry.duration)
      }
    }).observe({ type: 'event', buffered: true, durationThreshold: 16 } as PerformanceObserverInit)
  })
  const read = () =>
    page.evaluate(() => {
      const seen = (window as unknown as { __firstView: { lcp: number; lcpElement: string; lcpUrl: string; cls: number; blocking: number; interaction: number } }).__firstView
      const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
      const resource = seen.lcpUrl ? (performance.getEntriesByName(seen.lcpUrl)[0] as PerformanceResourceTiming | undefined) : undefined
      const ttfb = navigation?.responseStart ?? 0
      const requested = resource ? Math.max(ttfb, resource.requestStart || resource.startTime) : ttfb
      const arrived = resource ? Math.max(requested, resource.responseEnd) : ttfb
      return {
        fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0,
        lcp: seen.lcp,
        lcpElement: seen.lcpElement,
        cls: seen.cls,
        ttfb,
        loadDelay: requested - ttfb,
        loadDuration: arrived - requested,
        renderDelay: Math.max(0, seen.lcp - arrived),
        blocking: seen.blocking,
        interaction: seen.interaction,
      }
    })
  const scriptCost: Record<string, number> = {}
  if (traced) {
    session.on('Tracing.dataCollected', (event) => {
      for (const entry of event.value as { name?: string; dur?: number; args?: { data?: { url?: string }; fileName?: string } }[]) {
        const url = entry.args?.data?.url ?? entry.args?.fileName
        if (!url || !entry.dur || !/^(v8\.compile|v8\.compileModule|EvaluateScript|v8\.evaluateModule)$/.test(entry.name ?? '')) continue
        const file = url.split('/').at(-1) ?? url
        scriptCost[file] = (scriptCost[file] ?? 0) + entry.dur / 1000
      }
    })
    await session.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'v8', 'disabled-by-default-v8.compile'] } })
  }
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle', timeout: 120_000 })
  await page.waitForTimeout(1500)
  if (traced) {
    const complete = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve))
    await session.send('Tracing.end')
    await complete
  }
  if (click) {
    await page.locator(click).first().click()
    await page.waitForTimeout(1000)
  }
  const timing: Timing = await read()
  const metrics = await session.send('Performance.getMetrics')
  const scriptSeconds = metrics.metrics.find((metric) => metric.name === 'ScriptDuration')?.value ?? 0
  const first = { requests, bytes, byKind, fetched }
  // The same address again, with what the first view left in the cache.
  requests = 0
  bytes = 0
  byKind = {}
  fetched = []
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle', timeout: 120_000 })
  await page.waitForTimeout(1500)
  const again = await read()
  await context.close()
  return { ...first, ...timing, scriptSeconds, scriptCost, repeat: { requests, bytes, lcp: again.lcp } }
}

const report: Record<string, unknown> = { label: process.env.PERF_LABEL ?? '', at: new Date().toISOString(), url: origin.origin, profile, runs, acceptEncoding: acceptEncoding ?? 'browser default' }
const results: Record<string, unknown> = {}
for (const path of pages) {
  const views: View[] = []
  for (let run = 0; run < runs; run++) views.push(await view(path, scripts && run === runs - 1))
  const kinds = [...new Set(views.flatMap((one) => Object.keys(one.byKind)))]
  results[path] = {
    requests: median(views.map((one) => one.requests)),
    transferredBytes: median(views.map((one) => one.bytes)),
    bytesByKind: Object.fromEntries(kinds.map((kind) => [kind, median(views.map((one) => one.byKind[kind] ?? 0))])),
    fcpMs: Math.round(median(views.map((one) => one.fcp))),
    lcpMs: Math.round(median(views.map((one) => one.lcp))),
    lcpRangeMs: [Math.round(Math.min(...views.map((one) => one.lcp))), Math.round(Math.max(...views.map((one) => one.lcp)))],
    lcpElement: views.at(-1)?.lcpElement ?? '',
    lcpParts: {
      ttfbMs: Math.round(median(views.map((one) => one.ttfb))),
      loadDelayMs: Math.round(median(views.map((one) => one.loadDelay))),
      loadDurationMs: Math.round(median(views.map((one) => one.loadDuration))),
      renderDelayMs: Math.round(median(views.map((one) => one.renderDelay))),
    },
    cls: Number(median(views.map((one) => one.cls)).toFixed(4)),
    blockingMs: Math.round(median(views.map((one) => one.blocking))),
    scriptMs: Math.round(median(views.map((one) => one.scriptSeconds)) * 1000),
    ...(click ? { interactionMs: Math.round(median(views.map((one) => one.interaction))) } : {}),
    repeatView: {
      requests: median(views.map((one) => one.repeat.requests)),
      transferredBytes: median(views.map((one) => one.repeat.bytes)),
      lcpMs: Math.round(median(views.map((one) => one.repeat.lcp))),
    },
    ...(scripts ? { scriptCostMs: Object.fromEntries(Object.entries(views.at(-1)?.scriptCost ?? {}).map(([file, ms]) => [file, Math.round(ms * 10) / 10]).toSorted((a, b) => (b[1] as number) - (a[1] as number))) } : {}),
    ...(waterfall ? { waterfall: views.at(-1)?.fetched.toSorted((a, b) => a.startMs - b.startMs) ?? [] } : {}),
  }
  process.stderr.write(`${path} ${JSON.stringify({ ...(results[path] as object), waterfall: undefined })}\n`)
}
report.pages = results
await browser.close()
const json = `${JSON.stringify(report, null, 2)}\n`
if (process.env.PERF_OUT) {
  mkdirSync(dirname(process.env.PERF_OUT), { recursive: true })
  writeFileSync(process.env.PERF_OUT, json)
}
else process.stdout.write(json)

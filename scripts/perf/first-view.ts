// First view of public pages in Chromium with an empty cache, on an emulated slow phone (Lighthouse's mobile
// profile: 150 ms round trip, 1.6 Mbit/s down, CPU slowed four times): requests, transferred bytes by kind, first
// and largest contentful paint, and cumulative layout shift. Medians over PERF_RUNS runs per page, as JSON.
//
//   node scripts/perf/first-view.ts
//
// PERF_URL (https://bench.candidate.vietstar.test:18444), PERF_ADDRESS (127.0.0.1), PERF_PAGES (comma-separated
// paths), PERF_RUNS (5), PERF_ACCEPT_ENCODING (overrides the browser's header, e.g. identity), PERF_LABEL,
// PERF_OUT (a file). Needs the Playwright browser of the web tests (`bun run --filter @vietstar/web e2e:browsers`).
import { chromium } from '@playwright/test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const origin = new URL(process.env.PERF_URL ?? 'https://bench.candidate.vietstar.test:18444')
const address = process.env.PERF_ADDRESS ?? '127.0.0.1'
const pages = (process.env.PERF_PAGES ?? '/,/products').split(',')
const runs = Number(process.env.PERF_RUNS ?? 5)
const acceptEncoding = process.env.PERF_ACCEPT_ENCODING

interface View { requests: number; bytes: number; byKind: Record<string, number>; fcp: number; lcp: number; lcpElement: string; cls: number }

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return (sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : sorted[middle]) ?? 0
}

const browser = await chromium.launch({ args: [`--host-resolver-rules=MAP ${origin.hostname} ${address}`] })

async function view(path: string): Promise<View> {
  // A new context each time: nothing cached, as on a first visit. The certificate is the bench stack's internal CA.
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 412, height: 823 },
    deviceScaleFactor: 1.75,
    isMobile: true,
    hasTouch: true,
    ...(acceptEncoding ? { extraHTTPHeaders: { 'Accept-Encoding': acceptEncoding } } : {}),
  })
  const page = await context.newPage()
  const session = await context.newCDPSession(page)
  await session.send('Network.enable')
  await session.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 })
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 })
  const kinds = new Map<string, string>()
  const byKind: Record<string, number> = {}
  let requests = 0
  let bytes = 0
  session.on('Network.requestWillBeSent', () => requests++)
  session.on('Network.responseReceived', (event) => kinds.set(event.requestId, event.type))
  session.on('Network.loadingFinished', (event) => {
    const kind = kinds.get(event.requestId) ?? 'Other'
    bytes += event.encodedDataLength
    byKind[kind] = (byKind[kind] ?? 0) + event.encodedDataLength
  })
  await page.addInitScript(() => {
    const seen = { lcp: 0, lcpElement: '', cls: 0 }
    Object.assign(window, { __firstView: seen })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { element?: Element; url?: string })[]) {
        seen.lcp = entry.startTime
        seen.lcpElement = `${entry.element?.tagName.toLowerCase() ?? '?'}${entry.url ? ` ${new URL(entry.url).pathname}` : ''}`
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
        if (!entry.hadRecentInput) seen.cls += entry.value
      }
    }).observe({ type: 'layout-shift', buffered: true })
  })
  await page.goto(new URL(path, origin).href, { waitUntil: 'networkidle', timeout: 120_000 })
  await page.waitForTimeout(1500)
  const timing = await page.evaluate(() => {
    const seen = (window as unknown as { __firstView: { lcp: number; lcpElement: string; cls: number } }).__firstView
    return { ...seen, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0 }
  })
  await context.close()
  return { requests, bytes, byKind, ...timing }
}

const report: Record<string, unknown> = { label: process.env.PERF_LABEL ?? '', at: new Date().toISOString(), url: origin.origin, runs, acceptEncoding: acceptEncoding ?? 'browser default' }
const results: Record<string, unknown> = {}
for (const path of pages) {
  const views: View[] = []
  for (let run = 0; run < runs; run++) views.push(await view(path))
  const kinds = [...new Set(views.flatMap((one) => Object.keys(one.byKind)))]
  results[path] = {
    requests: median(views.map((one) => one.requests)),
    transferredBytes: median(views.map((one) => one.bytes)),
    bytesByKind: Object.fromEntries(kinds.map((kind) => [kind, median(views.map((one) => one.byKind[kind] ?? 0))])),
    fcpMs: Math.round(median(views.map((one) => one.fcp))),
    lcpMs: Math.round(median(views.map((one) => one.lcp))),
    lcpRangeMs: [Math.round(Math.min(...views.map((one) => one.lcp))), Math.round(Math.max(...views.map((one) => one.lcp)))],
    lcpElement: views.at(-1)?.lcpElement ?? '',
    cls: Number(median(views.map((one) => one.cls)).toFixed(4)),
  }
  process.stderr.write(`${path} ${JSON.stringify(results[path])}\n`)
}
report.pages = results
await browser.close()
const json = `${JSON.stringify(report, null, 2)}\n`
if (process.env.PERF_OUT) {
  mkdirSync(dirname(process.env.PERF_OUT), { recursive: true })
  writeFileSync(process.env.PERF_OUT, json)
}
else process.stdout.write(json)

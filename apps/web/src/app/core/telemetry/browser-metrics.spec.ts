import { ApplicationRef, Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router } from '@angular/router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Metric } from 'web-vitals'
import { Code, ConnectError } from '@connectrpc/connect'
import { SystemService } from '@vietstar/api-client/system'
import { measure as startMeasuring } from './browser-metrics'

const vitals = vi.hoisted(() => ({ report: [] as ((metric: unknown) => void)[] }))
vi.mock('web-vitals', () => {
  const on = (report: (metric: unknown) => void) => vitals.report.push(report)
  return { onLCP: on, onINP: on, onCLS: on }
})

@Component({ template: '' })
class Page {}

const PING = 'vietstar.system.v1.SystemService/Ping'
const REQUEST = { service: SystemService, method: SystemService.method.ping }

describe('browser metrics', () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
  let visibility: DocumentVisibilityState = 'visible'

  const tag = Object.assign(document.createElement('meta'), { name: 'vietstar-telemetry', content: '0.25;sha-1a2b3c4' })

  beforeEach(() => {
    document.head.append(tag)
    vitals.report.length = 0
    visibility = 'visible'
    fetch.mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'products/:slug', component: Page },
          { path: 'contact', component: Page },
        ]),
      ],
    })
  })

  afterEach(() => {
    tag.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fetch.mockReset()
  })

  const start = () => startMeasuring(TestBed.inject(ApplicationRef))

  function measure(name: Metric['name'], value: number, startTime?: number, id: string = name, navigationStartTime = 0): void {
    vitals.report[0]?.({
      id,
      name,
      value,
      navigationStartTime,
      entries: startTime === undefined ? [] : [{ startTime, name: 'https://site.example.test/?q=0912345678' }],
    })
  }

  function hide(): void {
    visibility = 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
    visibility = 'visible'
    document.dispatchEvent(new Event('visibilitychange'))
  }

  const bodies = () => fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as Record<string, unknown>)

  it('sends the three vitals of a page view when it is hidden, each with the route it happened on', async () => {
    const router = TestBed.inject(Router)
    await router.navigateByUrl('/products/may-xay?phone=0912345678#an')
    vi.spyOn(performance, 'now').mockReturnValue(5_000)
    start()
    await router.navigateByUrl('/contact?email=an@example.test')
    measure('LCP', 1830.4, 1800)
    measure('INP', 96, 7_000)
    measure('CLS', 0.021_37)
    expect(fetch).not.toHaveBeenCalled()
    hide()

    expect(fetch.mock.calls[0]?.[0]).toBe('/api/client-metrics')
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true })
    expect(bodies()).toEqual([
      {
        release: 'sha-1a2b3c4',
        device: 'tablet',
        vitals: [
          { name: 'LCP', value: 1830, route: '/products/:slug' },
          { name: 'INP', value: 96, route: '/contact' },
          { name: 'CLS', value: 0.0214, route: '/products/:slug' },
        ],
        calls: [],
      },
    ])
  })

  it('counts a page view once, however often it is hidden, and a restored one again', () => {
    start()
    measure('CLS', 0.01)
    hide()
    measure('CLS', 0.02)
    hide()
    expect(fetch).toHaveBeenCalledTimes(1)
    measure('CLS', 0.03, undefined, 'restored')
    hide()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('counts a metric without an entry for the page the view began on, however many were opened since', async () => {
    const router = TestBed.inject(Router)
    const now = vi.spyOn(performance, 'now')
    await router.navigateByUrl('/products/may-xay')
    start()
    for (let page = 1; page <= 60; page++) {
      now.mockReturnValue(page * 1_000)
      await router.navigateByUrl(page % 2 ? '/contact' : '/products/may-xay')
    }
    measure('CLS', 0)
    // The browser restored the document while /contact was open; its visitor has gone on since.
    measure('LCP', 12, undefined, 'restored', 59_500)
    hide()
    expect(bodies()[0]?.['vitals']).toEqual([
      { name: 'CLS', value: 0, route: '/products/:slug' },
      { name: 'LCP', value: 12, route: '/contact' },
    ])
  })

  it('leaves out what belongs to a page that was left before the measuring began, and measures from there on', async () => {
    const router = TestBed.inject(Router)
    const landed = vi.spyOn(performance, 'getEntriesByType')
    landed.mockReturnValue([{ name: 'https://site.example.test/products/may-xay' } as PerformanceNavigationTiming])
    await router.navigateByUrl('/products/may-xay')
    await router.navigateByUrl('/contact')
    const now = vi.spyOn(performance, 'now').mockReturnValue(3_000)
    start()
    measure('LCP', 900, 850)
    measure('CLS', 0)
    measure('INP', 24, 800)
    now.mockReturnValue(6_000)
    measure('INP', 40, 5_000)
    hide()
    expect(bodies()[0]?.['vitals']).toEqual([{ name: 'INP', value: 40, route: '/contact' }])
  })

  it('keeps the first page when only its query changed before the measuring began, also with other escapes in its path', async () => {
    const router = TestBed.inject(Router)
    const opened = '/products/%6day-xay'
    vi.spyOn(performance, 'getEntriesByType').mockReturnValue([
      { name: `https://site.example.test${opened}` } as PerformanceNavigationTiming,
    ])
    await router.navigateByUrl(opened)
    await router.navigateByUrl(`${opened}?topic=machines`)
    vi.spyOn(performance, 'now').mockReturnValue(3_000)
    start()
    measure('LCP', 900, 850)
    hide()
    expect(bodies()[0]?.['vitals']).toEqual([{ name: 'LCP', value: 900, route: '/products/:slug' }])
  })

  it.each([
    [390, 'mobile'],
    [768, 'tablet'],
    [1279, 'tablet'],
    [1280, 'desktop'],
  ])('names a window of %i pixels %s', (width, device) => {
    vi.stubGlobal('innerWidth', width)
    start()
    measure('LCP', 1, 1)
    hide()
    expect(bodies()[0]).toMatchObject({ device })
  })

  it('sends failed calls together, and stops after twenty a page', () => {
    vi.useFakeTimers()
    const callFailed = start()
    callFailed(REQUEST, new ConnectError('typed 0912345678', Code.Unavailable))
    callFailed(REQUEST, new ConnectError('refused', Code.InvalidArgument))
    callFailed(REQUEST, new ConnectError('fault', Code.Internal, { 'x-request-id': 'id' }))
    expect(fetch).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(bodies()).toEqual([
      {
        release: 'sha-1a2b3c4',
        device: 'tablet',
        vitals: [],
        calls: [
          { method: PING, status: 'Unavailable' },
          { method: PING, status: 'Internal', requestId: 'id' },
        ],
      },
    ])
    for (let i = 0; i < 100; i++) callFailed(REQUEST, new ConnectError('no', Code.Unavailable))
    vi.advanceTimersByTime(10_000)
    expect(bodies().flatMap((body) => body['calls'])).toHaveLength(20)
    expect(bodies().every((body) => (body['calls'] as unknown[]).length <= 5)).toBe(true)
  })

  it('sends nothing for a page view without a measurement', () => {
    start()
    hide()
    expect(fetch).not.toHaveBeenCalled()
  })
})

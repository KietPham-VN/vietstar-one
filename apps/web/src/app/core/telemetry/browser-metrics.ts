import type { ApplicationRef } from '@angular/core'
import { NavigationEnd, Router } from '@angular/router'
import { type Metric, onCLS, onINP, onLCP } from 'web-vitals'
import { type FailedCall, failedCall } from './failed-calls'
import { routeTemplate } from './route-template'
import { sendReport } from './send-report'
import { telemetrySettings } from './telemetry-settings'

/** The server's endpoint (src/Vietstar.Server/ClientMetrics.cs), which accepts only values of these shapes. */
const ENDPOINT = '/api/client-metrics'

/** At most this many failed calls a page and a report; the server reads no more of one report either. */
const MAX_CALLS = 20
const CALLS_IN_REPORT = 5
/** Failures come in groups (a page's calls, their retries): they wait this long for each other. */
const CALL_DELAY_MS = 2_000
/** Navigations remembered to tell on which page something was measured. */
const MAX_VISITS = 50

interface Vital {
  name: string
  value: number
  route: string
}

/** The layout's own breakpoints (DESIGN.md), from the window's width: the browser's name is never read. */
function deviceClass(width: number): string {
  if (width < 768) return 'mobile'
  return width < 1280 ? 'tablet' : 'desktop'
}

/**
 * Measures LCP, INP and CLS of this page view and collects its failed calls. Loaded only when an environment asks for
 * it (telemetry.ts). web-vitals is used without its attribution build, whose reports name elements and addresses.
 */
class BrowserMetrics {
  private readonly release = telemetrySettings()[1]
  private readonly device = deviceClass(globalThis.innerWidth)
  /** When each page of this visit was opened: one document sees many routes, and a slow interaction belongs to one. */
  private readonly visits: { at: number; route: string }[]
  private readonly measured = new Set<string>()
  private vitals: Vital[] = []
  private calls: FailedCall[] = []
  private callCount = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(app: ApplicationRef) {
    const router = app.injector.get(Router)
    this.visits = [{ at: 0, route: routeTemplate(router) }]
    router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) this.opened(routeTemplate(router))
    })
    const add = (metric: Metric) => {
      this.add(metric)
    }
    onLCP(add)
    onINP(add)
    onCLS(add)
    // On the document, after web-vitals' own listeners on the window (capture phase): they report their last values there.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') this.flush()
    })
  }

  readonly callFailed = (...failure: Parameters<typeof failedCall>): void => {
    const call = failedCall(...failure)
    if (!call || this.callCount >= MAX_CALLS) return
    this.callCount++
    this.calls.push(call)
    if (this.calls.length >= CALLS_IN_REPORT) this.flush()
    else
      this.timer ??= setTimeout(() => {
        this.flush()
      }, CALL_DELAY_MS)
  }

  private opened(route: string): void {
    if (this.visits.at(-1)?.route === route) return
    this.visits.push({ at: performance.now(), route })
    if (this.visits.length > MAX_VISITS) this.visits.shift()
  }

  /** web-vitals reports again when a page that was hidden goes on; a histogram counts each page view once. */
  private add({ id, name, value, entries, navigationType }: Metric): void {
    if (this.measured.has(id)) return
    this.measured.add(id)
    // Without an entry (no shift, or a page restored from the browser's cache) it belongs to the page the view began on:
    // the first of the document, or the one that was restored, which is open now.
    const at = entries[0]?.startTime ?? (navigationType === 'back-forward-cache' ? Infinity : 0)
    const route = (this.visits.findLast((visit) => visit.at <= at) ?? this.visits[0])?.route ?? '/'
    this.vitals.push({ name, value: name === 'CLS' ? Math.round(value * 10_000) / 10_000 : Math.round(value), route })
  }

  private flush(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.vitals.length === 0 && this.calls.length === 0) return
    void sendReport(ENDPOINT, JSON.stringify({ release: this.release, device: this.device, vitals: this.vitals, calls: this.calls }))
    this.vitals = []
    this.calls = []
  }
}

export type ReportFailedCall = BrowserMetrics['callFailed']

/** Measures from now on; returns what reports a call that failed. */
export function measure(app: ApplicationRef): ReportFailedCall {
  return new BrowserMetrics(app).callFailed
}

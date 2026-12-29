import type { ApplicationRef } from '@angular/core'
import { Router } from '@angular/router'
import type { Interceptor } from '@connectrpc/connect'
import type { BrowserMetrics } from './browser-metrics'
import { telemetrySettings } from './telemetry-settings'

type Metrics = Pick<BrowserMetrics, 'callFailed'>
type Load = () => Promise<{ BrowserMetrics: new (router: Router, release: string) => Metrics }>

/** Of this page view, in the browser only: main.ts starts it, and the renderer never does. */
let metrics: Promise<Metrics | undefined> | undefined

/**
 * Decides once whether this page view measures itself. The code that measures is a chunk of its own, loaded after the
 * page is stable and only when it is needed, so an environment that collects nothing pays nothing.
 */
export function startTelemetry(app: ApplicationRef, load: Load = () => import('./browser-metrics'), random = Math.random()): void {
  const settings = telemetrySettings(document)
  metrics =
    settings && random < settings.sample
      ? app
          .whenStable()
          .then(load)
          .then((module) => new module.BrowserMetrics(app.injector.get(Router), settings.release))
          // Measuring is optional: a chunk that does not load is no error of the page.
          .catch(() => undefined)
      : undefined
}

/** Hands over each call that fails; which of them count, and what is told of them, is decided in the other chunk. */
export const failedCallInterceptor: Interceptor = (next) => (req) =>
  next(req).catch((error: unknown) => {
    void metrics?.then((measuring) => measuring?.callFailed(`${req.service.typeName}/${req.method.name}`, error))
    throw error
  })

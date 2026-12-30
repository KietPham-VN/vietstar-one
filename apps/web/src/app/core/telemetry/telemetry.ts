import type { ApplicationRef } from '@angular/core'
import type { Interceptor } from '@connectrpc/connect'
import type { ReportFailedCall } from './browser-metrics'
import { telemetrySettings } from './telemetry-settings'

type Load = () => Promise<{ measure: (app: ApplicationRef) => ReportFailedCall }>

/** Of this page view, in the browser only: main.ts starts it, and the renderer never does. */
let measuring: Promise<ReportFailedCall | undefined> | undefined

/**
 * Decides once whether this page view measures itself. The code that measures is a chunk of its own, loaded after the
 * page is stable and only when it is needed, so an environment that collects nothing pays nothing.
 */
export function startTelemetry(app: ApplicationRef, load: Load = () => import('./browser-metrics')): void {
  // No tag is a share of 0, and a share that is no number is never larger.
  measuring =
    Math.random() < Number(telemetrySettings()[0])
      ? app
          .whenStable()
          .then(load)
          .then((module) => module.measure(app))
          // Measuring is optional: a chunk that does not load is no error of the page.
          .catch(() => undefined)
      : undefined
}

/** Hands over a call that failed; whether it counts, and what is told of it, is decided in the other chunk. */
export const failedCallInterceptor: Interceptor = (next) => async (request) => {
  try {
    return await next(request)
  } catch (error) {
    void measuring?.then((report) => report?.(request, error))
    throw error
  }
}

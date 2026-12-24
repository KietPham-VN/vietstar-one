import { DOCUMENT, ErrorHandler, inject, Injectable, isDevMode, PLATFORM_ID, type Provider } from '@angular/core'
import { isPlatformBrowser } from '@angular/common'

/** The server's endpoint (src/Vietstar.Server/ClientErrors.cs), which cleans every field again. */
const ENDPOINT = '/api/client-errors'

/** A broken screen can throw on every change: a page reports each error once, and at most this many. */
const MAX_REPORTS = 5

/**
 * Unhandled errors go to the console, as Angular's own handler sends them, and
 * from a production build in the browser also to the server's log. Sent: the
 * error's name, message and stack and the page's path. Never the query string,
 * the user, form values or cookies. Errors while rendering on the server
 * reach its log through the console.
 */
@Injectable()
export class ReportingErrorHandler implements ErrorHandler {
  private readonly document = inject(DOCUMENT)
  private readonly enabled = isPlatformBrowser(inject(PLATFORM_ID)) && !isDevMode()
  private readonly reported = new Set<string>()

  handleError(error: unknown): void {
    console.error('ERROR', error)
    if (this.enabled) this.report(error)
  }

  /** Sends one report, best effort: a failure to report is not an error of its own. */
  report(error: unknown): void {
    const { name, message, stack } = error instanceof Error ? error : { name: 'NonError', message: String(error), stack: undefined }
    const key = `${name}: ${message}`
    if (this.reported.has(key) || this.reported.size >= MAX_REPORTS) return
    this.reported.add(key)
    void globalThis
      .fetch(ENDPOINT, {
        method: 'POST',
        // The page may be closing; the caller's identity is neither needed nor sent.
        keepalive: true,
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          message: message.slice(0, 500),
          stack: stack?.slice(0, 4000),
          path: this.document.location.pathname,
        }),
      })
      .catch(() => undefined)
  }
}

export function provideErrorReporting(): Provider {
  return { provide: ErrorHandler, useClass: ReportingErrorHandler }
}

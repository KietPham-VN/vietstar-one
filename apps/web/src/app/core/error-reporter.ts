import { DOCUMENT, ErrorHandler, inject, Injectable, Injector, isDevMode, PLATFORM_ID, type Provider } from '@angular/core'
import { isPlatformBrowser } from '@angular/common'
import { Router } from '@angular/router'
import { isStaleChunkError } from './routing/chunk-reload'
import { routeTemplate } from './telemetry/route-template'
import { sendReport } from './telemetry/send-report'
import { telemetrySettings } from './telemetry/telemetry-settings'

/** The server's endpoint (src/Vietstar.Server/ClientErrors.cs), which accepts only values of these shapes. */
const ENDPOINT = '/api/client-errors'

/** A broken screen can throw on every change: a page reports each error once, and at most this many. */
const MAX_REPORTS = 5
const MAX_FRAMES = 10

/** Code can set an error's name to anything, so only these are repeated; the server has the same list. */
const NAMES = new Set(
  (
    'Error TypeError RangeError ReferenceError SyntaxError URIError EvalError AggregateError AbortError DataCloneError InvalidStateError ' +
    'NetworkError NotAllowedError NotFoundError NotSupportedError QuotaExceededError SecurityError TimeoutError ConnectError HttpErrorResponse'
  ).split(' '),
)

/** What finds an error without repeating it: its message can quote what somebody typed, so no text is part of it. */
export interface ErrorReport {
  name: string
  /** Angular's error number (NG0100) or a failed call's gRPC status (RPC14). */
  code?: string
  /** The page as its route is written: /admin/users/:userId. */
  route: string
  /** Positions in the build's own files: main-Q4FBSTRU.js:1:2345, or server.mjs:1:2 while rendering. */
  frames: string[]
  /** Set for a script that did not load: without it such a failure and another error without a stack would look the same. */
  kind?: 'chunk'
}

/**
 * The positions of a stack that lie in the build's own files. The message, which most browsers repeat at the top, is cut
 * off, and a line counts only when its whole address, from its first scheme on, ends in such a file without a query.
 */
function framesOf({ stack = '', message }: Error): string[] {
  const start = stack.indexOf(message)
  const lines = (start < 0 ? stack : stack.slice(start + message.length)).split('\n')
  return lines
    .map(
      (line) =>
        /^:\/\/[^\s?#]*\/((?:(?:main|polyfills|chunk)-[\w-]{8}\.js|[\w.-]{1,40}\.mjs):\d+:\d+)\)?$/.exec(
          line.slice(line.indexOf('://')),
        )?.[1],
    )
    .filter((frame) => frame !== undefined)
    .slice(0, MAX_FRAMES)
}

export function describe(error: unknown, route: string): ErrorReport {
  if (!(error instanceof Error)) return { name: 'NonError', route, frames: [] }
  const status = error.name === 'ConnectError' && 'code' in error && typeof error.code === 'number' ? `RPC${error.code}` : undefined
  return {
    name: NAMES.has(error.name) ? error.name : 'Other',
    code: /^NG0\d{2,5}\b/.exec(error.message)?.[0] ?? status,
    route,
    frames: framesOf(error),
    ...(isStaleChunkError(error) ? { kind: 'chunk' as const } : {}),
  }
}

/**
 * Unhandled errors go to the visitor's own console whole, as Angular's handler
 * sends them, and from a production build also to the server's log, as an
 * `ErrorReport`. While rendering on the server the console is the container's
 * log, so the report is written there as well, never the error.
 */
@Injectable()
export class ReportingErrorHandler implements ErrorHandler {
  private readonly injector = inject(Injector)
  private readonly inBrowser = isPlatformBrowser(inject(PLATFORM_ID))
  private readonly enabled = this.inBrowser && !isDevMode()
  private readonly reported = new Set<string>()

  handleError(error: unknown): void {
    console.error('ERROR', this.inBrowser ? error : this.line(error))
    if (this.enabled) this.report(error)
  }

  /** The report as a line of the server's log. An error object can throw when it is read. */
  private line(error: unknown): string {
    try {
      return JSON.stringify(describe(error, this.route()))
    } catch {
      return 'unreadable error'
    }
  }

  /** Sends one report; an error object can throw when it is read, and that is not an error of its own. */
  report(error: unknown): void {
    try {
      const report = describe(error, this.route())
      const body = JSON.stringify(report)
      if (this.reported.has(body) || this.reported.size >= MAX_REPORTS) return
      this.reported.add(body)
      // Known only where the environment collects telemetry; the frames name the build in any case.
      const release = telemetrySettings(this.injector.get(DOCUMENT))?.release
      void sendReport(ENDPOINT, release ? JSON.stringify({ ...report, release }) : body)
    } catch {
      // Nothing to send.
    }
  }

  /** Read when an error happens: the router itself needs the error handler. */
  private route(): string {
    return routeTemplate(this.injector.get(Router))
  }
}

export function provideErrorReporting(): Provider {
  return { provide: ErrorHandler, useClass: ReportingErrorHandler }
}

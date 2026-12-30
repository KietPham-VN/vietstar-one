import { ErrorHandler, inject, Injector, isDevMode, type Provider } from '@angular/core'
import { Router } from '@angular/router'
import { ConnectError } from '@connectrpc/connect'
import { isStaleChunkError } from './routing/chunk-reload'
import { routeTemplate } from './telemetry/route-template'
import { sendReport } from './telemetry/send-report'
import { telemetrySettings } from './telemetry/telemetry-settings'

/** The server's endpoint (src/Vietstar.Server/ClientErrors.cs), which accepts only values of these shapes. */
const ENDPOINT = '/api/client-errors'

/** What the scripts of the browser build are called; the renderer's files are in server-error-handler.ts. */
const BROWSER_FILE = /^:\/\/[^\s?#]*\/((?:main|polyfills|chunk)-[\w-]{8}\.js:\d+:\d+)\)?$/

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
  /** The release the page came from, known only where the environment collects telemetry; the frames name the build anyway. */
  release?: string
}

/**
 * The positions of a stack that lie in the build's own files. The message, which most browsers repeat at the top, is cut
 * off, and a line counts only when its whole address, from its first scheme on, ends in such a file without a query. Ten
 * positions at most.
 */
function framesOf({ stack = '', message }: Error, file: RegExp): string[] {
  const start = stack.indexOf(message)
  const lines = (start < 0 ? stack : stack.slice(start + message.length)).split('\n')
  return lines
    .map((line) => file.exec(line.slice(line.indexOf('://')))?.[1])
    .filter((frame) => frame !== undefined)
    .slice(0, 10)
}

/** `file` finds the position in the part of a stack line from its scheme on. */
export function describe(error: unknown, route: string, file = BROWSER_FILE): ErrorReport {
  if (!(error instanceof Error)) return { name: 'NonError', route, frames: [] }
  const status = error instanceof ConnectError ? `RPC${error.code}` : undefined
  return {
    name: NAMES.has(error.name) ? error.name : 'Other',
    code: /^NG0\d{2,5}\b/.exec(error.message)?.[0] ?? status,
    route,
    frames: framesOf(error, file),
    kind: isStaleChunkError(error) ? 'chunk' : undefined,
  }
}

/**
 * Sends the reports of one page view. A broken screen can throw on every change, so each error is reported once and at
 * most five are. The router is read then: it needs the error handler itself.
 */
export function errorReporter(injector: Injector): (error: unknown) => void {
  const reported = new Set<string>()
  return (error) => {
    try {
      const report = describe(error, routeTemplate(injector.get(Router)))
      report.release = telemetrySettings()[1]
      const body = JSON.stringify(report)
      if (reported.has(body) || reported.size >= 5) return
      reported.add(body)
      void sendReport(ENDPOINT, body)
    } catch {
      // An error object can throw when it is read, and that is not an error of its own.
    }
  }
}

/**
 * Unhandled errors go to the visitor's own console whole, as Angular's handler sends them, and from a production build
 * also to the server's log, as an `ErrorReport`. The renderer has a handler of its own (server-error-handler.ts).
 */
export function provideErrorReporting(): Provider {
  return {
    provide: ErrorHandler,
    useFactory: () => {
      const report = errorReporter(inject(Injector))
      return {
        handleError: (error: unknown) => {
          console.error('ERROR', error)
          if (!isDevMode()) report(error)
        },
      }
    },
  }
}

import { ErrorHandler, inject, Injectable, Injector, type Provider } from '@angular/core'
import { Router } from '@angular/router'
import { describe } from './error-reporter'
import { routeTemplate } from './telemetry/route-template'

/** The renderer runs from modules: server.mjs, chunk-Q4FBSTRU.mjs. */
const SERVER_FILE = /^:\/\/[^\s?#]*\/([\w.-]{1,40}\.mjs:\d+:\d+)\)?$/

/**
 * The renderer's error handler. Its console is the container's log, so it writes the `ErrorReport`, never the error,
 * whose text can quote what somebody typed.
 */
@Injectable()
class RenderingErrorHandler implements ErrorHandler {
  private readonly injector = inject(Injector)

  handleError(error: unknown): void {
    console.error('ERROR', this.line(error))
  }

  /** An error object can throw when it is read. The router is read here: it needs the error handler itself. */
  private line(error: unknown): string {
    try {
      return JSON.stringify(describe(error, routeTemplate(this.injector.get(Router)), SERVER_FILE))
    } catch {
      return 'unreadable error'
    }
  }
}

export function provideServerErrorReporting(): Provider {
  return { provide: ErrorHandler, useClass: RenderingErrorHandler }
}

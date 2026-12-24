import { ErrorHandler } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { provideErrorReporting, ReportingErrorHandler } from './error-reporter'

describe('error reporting', () => {
  const fetch = vi.fn<typeof globalThis.fetch>()

  beforeEach(() => {
    fetch.mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    TestBed.configureTestingModule({ providers: [ReportingErrorHandler, provideErrorReporting()] })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fetch.mockReset()
    window.history.replaceState(null, '', '/')
  })

  const handler = () => TestBed.inject(ReportingErrorHandler)

  /** The first request, with its body as text. */
  function sent() {
    const [url, init] = fetch.mock.calls[0] ?? []
    return { url, init, body: init?.body as string }
  }

  it('replaces the handler Angular uses', () => {
    expect(TestBed.inject(ErrorHandler)).toBeInstanceOf(ReportingErrorHandler)
  })

  it('sends the error and the path, without the query string or credentials', () => {
    window.history.replaceState(null, '', '/login?code=secret')
    handler().report(new TypeError('x is undefined'))

    const { url, init, body } = sent()
    expect(url).toBe('/api/client-errors')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', keepalive: true })
    const report = JSON.parse(body) as Record<string, string>
    expect(report).toMatchObject({ name: 'TypeError', message: 'x is undefined', path: '/login' })
    expect(report['stack']).toContain('x is undefined')
    expect(body).not.toContain('secret')
  })

  it('reports each error once and stops after five', () => {
    const reporter = handler()
    for (let i = 0; i < 10; i++) {
      reporter.report(new Error(`failure ${i}`))
      reporter.report(new Error(`failure ${i}`))
    }
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('accepts anything thrown, and a failed report stays silent', async () => {
    fetch.mockRejectedValue(new TypeError('offline'))
    handler().report('plain text')
    await Promise.resolve()
    expect(sent().body).toContain('"name":"NonError"')
  })

  it('writes to the console and sends nothing from a development build', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = new Error('development')
    handler().handleError(error)
    expect(write).toHaveBeenCalledWith('ERROR', error)
    expect(fetch).not.toHaveBeenCalled()
  })
})

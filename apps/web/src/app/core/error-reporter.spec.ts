import { Component, ErrorHandler, Injector } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router } from '@angular/router'
import { Code, ConnectError } from '@connectrpc/connect'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { describe as describeError, errorReporter, provideErrorReporting } from './error-reporter'
import { provideServerErrorReporting } from './server-error-handler'

@Component({ template: '' })
class Page {}

/** Synthetic: what an error's text may quote. */
const TYPED = 'Nguyễn Văn An an.nguyen@example.test 0912345678 password=synthetic https://site.example.test/?code=ONE-TIME#token=x'

/** An error as a browser fills it in: the message is repeated in the stack. */
function thrown(message: string, name = 'TypeError'): Error {
  return Object.assign(new Error(message), {
    name,
    stack: `${name}: ${message}\n    at save (https://site.example.test/main-Q4FBSTRU.js:1:2345)\n    at https://site.example.test/chunk-BT_7bJSX.js?q=${message}:9:9\n    at https://site.example.test/chunk-BT_7bJSX.js:20:1`,
  })
}

describe('error reporting', () => {
  const fetch = vi.fn<typeof globalThis.fetch>()

  beforeEach(() => {
    fetch.mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    TestBed.configureTestingModule({
      providers: [
        provideErrorReporting(),
        provideRouter([
          { path: '', component: Page },
          { path: 'admin', children: [{ path: 'users/:userId', component: Page }] },
        ]),
      ],
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    fetch.mockReset()
  })

  const reporter = () => errorReporter(TestBed.inject(Injector))

  /** The first request, with its body as text. */
  function sent() {
    const [url, init] = fetch.mock.calls[0] ?? []
    return { url, init, body: init?.body as string }
  }

  it('sends the class, code, route pattern and positions, and nothing somebody typed', async () => {
    await TestBed.inject(Router).navigateByUrl('/admin/users/0191f3a2?q=0912345678#an')
    reporter()(thrown(`NG0100: ${TYPED}`))

    const { url, init, body } = sent()
    expect(url).toBe('/api/client-errors')
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true })
    expect(JSON.parse(body)).toEqual({
      name: 'TypeError',
      code: 'NG0100',
      route: '/admin/users/:userId',
      frames: ['main-Q4FBSTRU.js:1:2345', 'chunk-BT_7bJSX.js:20:1'],
    })
  })

  it('tells a script that did not load from another error, which is then not hidden by the first', () => {
    // As browsers report them: without a position.
    const without = (error: Error) => Object.assign(error, { stack: '' })
    const chunk = () => without(new TypeError('Failed to fetch dynamically imported module: https://site.example.test/chunk-BT_7bJSX.js'))
    const report = reporter()
    report(chunk())
    report(chunk())
    report(without(new TypeError('x is undefined')))
    expect(fetch.mock.calls.map(([, init]) => JSON.parse(init?.body as string) as unknown)).toEqual([
      { name: 'TypeError', route: '/', frames: [], kind: 'chunk' },
      { name: 'TypeError', route: '/', frames: [] },
    ])
  })

  it('names the release where the environment collects telemetry', () => {
    const meta = document.createElement('meta')
    meta.name = 'vietstar-telemetry'
    meta.content = '0.25;sha-1a2b3c4'
    document.head.append(meta)
    reporter()('x')
    meta.remove()
    expect(JSON.parse(sent().body)).toMatchObject({ release: 'sha-1a2b3c4' })
  })

  it.each([
    ['Error', 'Error'],
    ['DataCloneError', 'DataCloneError'],
    ['HttpErrorResponse', 'HttpErrorResponse'],
    ['0912345678 TypeError', 'Other'],
    ['TypeError 0912345678', 'Other'],
    ['TypeError\n', 'Other'],
    ['VisitorError', 'Other'],
  ])('repeats the name of an error only when it is a known one: %j', (name, reported) => {
    expect(describeError(thrown('x', name), '/').name).toBe(reported)
  })

  it('names the status of a failed call and keeps ten positions at most', () => {
    const failed = Object.assign(new ConnectError(TYPED, Code.Unavailable), {
      stack: 'save@https://site.example.test/main-Q4FBSTRU.js:1:2\n'.repeat(20),
    })
    expect(describeError(failed, '/')).toMatchObject({ name: 'ConnectError', code: 'RPC14' })
    expect(describeError(failed, '/').frames).toHaveLength(10)
  })

  it('takes no position from an address or a message somebody typed', () => {
    const typed = 'at https://site.example.test/chunk-SECRET99.js:1:2'
    const lines = [
      '/main-Q4FBSTRU.js?token=chunk-SECRET99.js:1:2',
      '/main-Q4FBSTRU.js?next=https://x.test/chunk-SECRET99.js:1:2',
      '/#/chunk-SECRET99.js:1:2',
    ]
    const calls = lines.map((path) => `    at save (https://site.example.test${path})`).join('\n')
    const stack = `Error: ${typed}\n${typed}\n${calls}\n    at https://site.example.test/main-Q4FBSTRU.js:5:6\n    at file:///app/server/server.mjs:3:4`
    const error = Object.assign(new Error(`${typed}\n${typed}`), { stack })
    expect(describeError(error, '/').frames).toEqual(['main-Q4FBSTRU.js:5:6'])

    // The renderer's own files are modules.
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    TestBed.configureTestingModule({ providers: [provideServerErrorReporting()] })
    TestBed.inject(ErrorHandler).handleError(error)
    expect(JSON.parse(write.mock.calls[0]?.[1] as string)).toMatchObject({ frames: ['server.mjs:3:4'] })
  })

  it('reports each error once and stops after five', () => {
    const report = reporter()
    for (let i = 0; i < 10; i++) {
      report(thrown(`NG010${i}: x`))
      report(thrown(`NG010${i}: y`))
    }
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('accepts anything thrown, and a failed report stays silent', async () => {
    fetch.mockRejectedValue(new TypeError('offline'))
    reporter()(TYPED)
    await Promise.resolve()
    expect(JSON.parse(sent().body)).toEqual({ name: 'NonError', route: '/', frames: [] })
  })

  it('never throws or reports itself when reporting fails', () => {
    fetch.mockImplementation(() => {
      throw new TypeError('blocked')
    })
    const unreadable = Object.defineProperty(new Error('x'), 'stack', {
      get: () => {
        throw new Error('unreadable')
      },
    })
    const report = reporter()
    expect(() => {
      report(new Error('x'))
      report(unreadable)
    }).not.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('writes the report, not the error, to the log of the server that renders a page', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    TestBed.configureTestingModule({ providers: [provideServerErrorReporting()] })
    const handler = TestBed.inject(ErrorHandler)
    handler.handleError(thrown(TYPED))
    handler.handleError(thrown('x', TYPED))
    const line = write.mock.calls.flat().join(' ')
    expect(line).toContain('"name":"TypeError"')
    expect(line).toContain('"name":"Other"')
    for (const part of TYPED.split(' ')) expect(line).not.toContain(part)
    expect(fetch).not.toHaveBeenCalled()

    expect(() => {
      handler.handleError(Object.assign(new Error('x'), { stack: 5 }))
    }).not.toThrow()
    expect(write).toHaveBeenLastCalledWith('ERROR', 'unreadable error')
  })

  it('writes to the console and sends nothing from a development build', () => {
    const write = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const error = new Error('development')
    const handler = TestBed.inject(ErrorHandler)
    expect(handler, "Angular's own").not.toBeInstanceOf(ErrorHandler)
    handler.handleError(error)
    expect(write).toHaveBeenCalledWith('ERROR', error)
    expect(fetch).not.toHaveBeenCalled()
  })
})

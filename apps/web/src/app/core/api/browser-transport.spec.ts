import { TestBed } from '@angular/core/testing'
import { Code, createClient } from '@connectrpc/connect'
import { SystemService } from '@vietstar/api-client/system'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_TRANSPORT, SESSION_HOOKS } from './api-transport'
import { provideBrowserTransport } from './browser-transport'

describe('browser transport', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('calls this origin with same-origin credentials, and logs the call in development', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    TestBed.configureTestingModule({
      providers: [provideBrowserTransport(), { provide: SESSION_HOOKS, useValue: { unauthenticated: vi.fn(), used: vi.fn() } }],
    })
    const system = createClient(SystemService, TestBed.inject(API_TRANSPORT))

    await expect(system.ping({})).rejects.toMatchObject({ code: Code.Unknown })

    const [url, init] = fetch.mock.calls[0] ?? []
    expect(url).toBe(`${location.origin}/vietstar.system.v1.SystemService/Ping`)
    expect(init?.credentials).toBe('same-origin')
    // Unit tests run as a development build: the call log is loaded and reports the failure.
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[rpc\] vietstar\.system\.v1\.SystemService\/Ping Unknown [\d.]+ ms id=-$/))
  })
})

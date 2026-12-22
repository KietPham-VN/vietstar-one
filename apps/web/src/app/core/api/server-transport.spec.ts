import { TestBed } from '@angular/core/testing'
import { Code, createClient } from '@connectrpc/connect'
import { SystemService } from '@vietstar/api-client/system'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { API_TRANSPORT } from './api-transport'
import { provideServerTransport, SERVER_TIMEOUT_MS } from './server-transport'

describe('server transport', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('gives up on an API that does not answer after the server deadline', async () => {
    // Accepts the request and never answers, as a hung backend does.
    const silent = createServer(() => undefined)
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
    vi.stubEnv('VIETSTAR_API_INTERNAL_URL', `http://127.0.0.1:${(silent.address() as AddressInfo).port}`)
    TestBed.configureTestingModule({ providers: [provideServerTransport()] })
    const system = createClient(SystemService, TestBed.inject(API_TRANSPORT))

    try {
      const started = performance.now()
      await expect(system.ping({})).rejects.toMatchObject({ code: Code.DeadlineExceeded })
      const waited = performance.now() - started

      expect(SERVER_TIMEOUT_MS).toBe(3_000)
      expect(waited).toBeGreaterThan(SERVER_TIMEOUT_MS - 500)
      expect(waited).toBeLessThan(SERVER_TIMEOUT_MS + 2_000)
    } finally {
      silent.closeAllConnections()
      silent.close()
    }
  }, 10_000)
})

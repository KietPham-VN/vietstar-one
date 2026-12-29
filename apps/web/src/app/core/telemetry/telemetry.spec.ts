import { ApplicationRef } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, type Router } from '@angular/router'
import { create } from '@bufbuild/protobuf'
import { Code, ConnectError, type UnaryRequest, type UnaryResponse } from '@connectrpc/connect'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { failedCallInterceptor, startTelemetry } from './telemetry'
import { telemetrySettings } from './telemetry-settings'

const loaded = { releases: [] as string[], calls: [] as unknown[] }

/** Stands in for browser-metrics.ts and records what reaches it. */
class Metrics {
  constructor(_router: Router, release: string) {
    loaded.releases.push(release)
  }
  callFailed(method: string, error: unknown): void {
    loaded.calls.push([method, error])
  }
}

const NAME = 'vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts'
const FAULT = new ConnectError('search 0912345678 failed', Code.Internal)

function tag(content: string): void {
  const meta = document.createElement('meta')
  meta.name = 'vietstar-telemetry'
  meta.content = content
  document.head.append(meta)
}

/** One call through the interceptor, answered by `answer`. */
function call(answer: () => Promise<UnaryResponse>) {
  const method = PublicCatalogService.method.listPublishedProducts
  const request = { stream: false, service: PublicCatalogService, method, message: create(method.input) } as unknown as UnaryRequest
  return failedCallInterceptor(answer)(request)
}

describe('browser telemetry', () => {
  afterEach(() => {
    document.querySelector('meta[name="vietstar-telemetry"]')?.remove()
    Object.assign(loaded, { releases: [], calls: [] })
  })

  const start = (random: number, load = vi.fn(() => Promise.resolve({ BrowserMetrics: Metrics }))) => {
    TestBed.configureTestingModule({ providers: [provideRouter([])] })
    startTelemetry(TestBed.inject(ApplicationRef), load, random)
    return load
  }

  it.each(['', '1', '1;'])('reads nothing from "%s"', (content) => {
    tag(content)
    expect(telemetrySettings(document)).toBeUndefined()
  })

  it('reads the share and the release', () => {
    tag('.25;0.1.0-local-1a2b3c4')
    expect(telemetrySettings(document)).toEqual({ sample: 0.25, release: '0.1.0-local-1a2b3c4' })
  })

  it.each([
    ['the environment does not ask', undefined],
    ['the page view is outside the sample', '0.5;sha-1'],
    ['the share is no number', 'x;sha-1'],
  ])('loads nothing where %s, and a failed call still fails', async (_case, content) => {
    if (content) tag(content)
    const load = start(0.5)
    await expect(call(() => Promise.reject(FAULT))).rejects.toBe(FAULT)
    await TestBed.inject(ApplicationRef).whenStable()
    expect(load).not.toHaveBeenCalled()
    expect(loaded.calls).toEqual([])
  })

  it('measures a page view inside the sample, and keeps the calls that failed before the code was there', async () => {
    tag('0.5;sha-1')
    start(0.49)
    await expect(call(() => Promise.reject(FAULT))).rejects.toBe(FAULT)
    await vi.waitFor(() => {
      expect(loaded.calls).toEqual([[NAME, FAULT]])
    })
    expect(loaded.releases).toEqual(['sha-1'])
  })

  it('leaves a call that succeeds alone', async () => {
    tag('1;sha-1')
    start(0)
    const response = {} as UnaryResponse
    await expect(call(() => Promise.resolve(response))).resolves.toBe(response)
    await vi.waitFor(() => {
      expect(loaded.releases).toEqual(['sha-1'])
    })
    expect(loaded.calls).toEqual([])
  })

  it('stays silent when its code does not load', async () => {
    tag('1;sha-1')
    const load = start(
      0,
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))),
    )
    await expect(call(() => Promise.reject(FAULT))).rejects.toBe(FAULT)
    await vi.waitFor(() => {
      expect(load).toHaveBeenCalled()
    })
    // An unhandled rejection would fail the run.
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(loaded.calls).toEqual([])
  })
})

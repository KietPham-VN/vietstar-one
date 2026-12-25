// The data loaders of core/query over an in-memory backend, without a component.
import { PLATFORM_ID, provideZonelessChangeDetection } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { type Code, ConnectError, type ConnectRouter, createRouterTransport } from '@connectrpc/connect'
import { vi } from 'vitest'
import { API_TRANSPORT } from '../app/core/api/api-transport'
import { QueryClient } from '../app/core/query/query-client'

/** A promise the test settles by hand. */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => (resolve = settle))
  return { promise, resolve }
}

export const failure = (code: Code) => new ConnectError('simulated', code)

export function setup(backend: (router: ConnectRouter) => void, platform: 'browser' | 'server' = 'browser'): QueryClient {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: PLATFORM_ID, useValue: platform },
      { provide: API_TRANSPORT, useValue: createRouterTransport(backend) },
    ],
  })
  const client = TestBed.inject(QueryClient)
  client.retryDelay = () => 0
  return client
}

/** Runs effects until `check` passes. */
export async function until(check: () => void): Promise<void> {
  await vi.waitFor(
    () => {
      TestBed.tick()
      check()
    },
    { timeout: 2_000, interval: 5 },
  )
}

/** Lets pending responses arrive and effects run. */
export async function flush(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    TestBed.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

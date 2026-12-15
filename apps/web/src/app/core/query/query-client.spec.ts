import type { JsonValue } from '@bufbuild/protobuf'
import { makeStateKey, PLATFORM_ID, provideZonelessChangeDetection, TransferState } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError, createRouterTransport } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it } from 'vitest'
import { API_TRANSPORT } from '../api/api-transport'
import { QueryClient, queryKey, type TransferCodec } from './query-client'

/*
 * Direct tests of the query cache every page depends on (audit findings
 * WEB-01 and TST-01): until now it was covered only through page tests. They
 * pin the behaviour any replacement must keep: one request per key, abort
 * when nobody reads, the retry policy, invalidation, TransferState for public
 * responses only, and clear() at the end of a session.
 */

const PUBLIC = PublicCatalogService.typeName
const STAFF = ProductService.typeName
const text: TransferCodec<unknown> = { encode: (data) => data as string, decode: (json) => json }

function setup(platform: 'browser' | 'server' = 'browser'): QueryClient {
  TestBed.configureTestingModule({
    providers: [
      provideZonelessChangeDetection(),
      { provide: PLATFORM_ID, useValue: platform },
      { provide: API_TRANSPORT, useValue: createRouterTransport(() => undefined) },
    ],
  })
  const client = TestBed.inject(QueryClient)
  client.retryDelay = () => 0
  return client
}

/** A promise the test settles by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => (resolve = settle))
  return { promise, resolve }
}

const failure = (code: Code) => new ConnectError('simulated', code)

describe('QueryClient', () => {
  describe('deduplication', () => {
    it('joins a request already running for the same key instead of loading twice', async () => {
      const client = setup()
      const gate = deferred<string>()
      let loads = 0
      const load = () => {
        loads++
        return gate.promise
      }
      const entry = client.ensure<unknown>('k', STAFF, load)
      expect(client.ensure<unknown>('k', STAFF, load)).toBe(entry)

      const first = client.fetch(entry)
      expect(client.fetch(entry)).toBe(first)
      expect(entry.fetching()).toBe(true)
      gate.resolve('data')
      await first

      expect(loads).toBe(1)
      expect(entry.data()).toBe('data')
      expect(entry.status()).toBe('success')
      expect(entry.fetching()).toBe(false)
    })

    it('uses the loader of the latest reader, so a load sees the current input', async () => {
      const client = setup()
      const entry = client.ensure<unknown>('k', STAFF, () => Promise.resolve('old input'))
      client.ensure<unknown>('k', STAFF, () => Promise.resolve('new input'))
      await client.fetch(entry)
      expect(entry.data()).toBe('new input')
    })
  })

  describe('cancellation', () => {
    it('aborts a request only when its last reader leaves, and loads again for the next one', () => {
      const client = setup()
      let signal: AbortSignal | undefined
      const entry = client.ensure<unknown>('k', STAFF, (abort) => {
        signal = abort
        return new Promise<string>(() => undefined)
      })
      client.subscribe(entry)
      client.subscribe(entry)
      void client.fetch(entry)

      client.unsubscribe(entry)
      expect(signal?.aborted).toBe(false)
      client.unsubscribe(entry)
      expect(signal?.aborted).toBe(true)
      expect(entry.inflight).toBeUndefined()
      expect(entry.fetching()).toBe(false)
      expect(client.needsFetch(entry, 60_000)).toBe(true)
    })

    it('discards a response that arrives after its request was aborted', async () => {
      const client = setup()
      const gate = deferred<string>()
      const entry = client.ensure<unknown>('k', STAFF, () => gate.promise)
      client.subscribe(entry)
      const request = client.fetch(entry)
      client.unsubscribe(entry)
      gate.resolve('too late')
      await request
      expect(entry.data()).toBeUndefined()
      expect(entry.status()).toBe('pending')
    })

    it('keeps the request running on the server, where the page waits for it', async () => {
      const client = setup('server')
      const gate = deferred<string>()
      let signal: AbortSignal | undefined
      const entry = client.ensure<unknown>('k', STAFF, (abort) => {
        signal = abort
        return gate.promise
      })
      client.subscribe(entry)
      const request = client.fetch(entry)
      client.unsubscribe(entry)
      expect(signal?.aborted).toBe(false)
      gate.resolve('rendered')
      await request
      expect(entry.data()).toBe('rendered')
    })
  })

  describe('retries', () => {
    it('retries an unavailable server twice, then reports the error', async () => {
      const client = setup()
      let loads = 0
      const entry = client.ensure<unknown>('k', STAFF, () => {
        loads++
        return Promise.reject(failure(Code.Unavailable))
      })
      await client.fetch(entry)
      expect(loads).toBe(3)
      expect(entry.status()).toBe('error')
      expect(ConnectError.from(entry.error()).code).toBe(Code.Unavailable)
      expect(entry.fetching()).toBe(false)
    })

    it('recovers when a retry succeeds', async () => {
      const client = setup()
      const outcomes = [failure(Code.Unavailable), failure(Code.DeadlineExceeded), 'loaded']
      const entry = client.ensure<unknown>('k', STAFF, () => {
        const next = outcomes.shift()
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next)
      })
      await client.fetch(entry)
      expect(outcomes).toHaveLength(0)
      expect(entry.status()).toBe('success')
      expect(entry.data()).toBe('loaded')
      expect(entry.error()).toBeUndefined()
    })

    it.each([Code.Unauthenticated, Code.PermissionDenied, Code.InvalidArgument, Code.NotFound, Code.Internal])(
      'does not retry an error that a retry cannot change (code %s)',
      async (code) => {
        const client = setup()
        let loads = 0
        const entry = client.ensure<unknown>('k', STAFF, () => {
          loads++
          return Promise.reject(failure(code))
        })
        await client.fetch(entry)
        expect(loads).toBe(1)
        expect(entry.status()).toBe('error')
      },
    )

    it('does not retry while rendering on the server', async () => {
      const client = setup('server')
      let loads = 0
      const entry = client.ensure<unknown>('k', STAFF, () => {
        loads++
        return Promise.reject(failure(Code.Unavailable))
      })
      await client.fetch(entry)
      expect(loads).toBe(1)
      expect(entry.status()).toBe('error')
    })
  })

  describe('staleness and invalidation', () => {
    it('loads again only when the data is missing, invalidated or older than staleTime', async () => {
      const client = setup()
      const entry = client.ensure<unknown>('k', STAFF, () => Promise.resolve('data'))
      expect(client.needsFetch(entry, 60_000)).toBe(true)
      await client.fetch(entry)
      expect(client.needsFetch(entry, 60_000)).toBe(false)
      entry.updatedAt.set(Date.now() - 120_000)
      expect(client.needsFetch(entry, 60_000)).toBe(true)
      entry.updatedAt.set(Date.now())
      entry.stale = true
      expect(client.needsFetch(entry, 60_000)).toBe(true)
    })

    it('invalidating a service refetches what is on screen and marks the rest stale', async () => {
      const client = setup()
      const loads = { shown: 0, hidden: 0, other: 0 }
      const shown = client.ensure<unknown>('unary:shown', STAFF, () => Promise.resolve(`shown ${++loads.shown}`))
      const hidden = client.ensure<unknown>('unary:hidden', STAFF, () => Promise.resolve(`hidden ${++loads.hidden}`))
      const other = client.ensure<unknown>('unary:other', PUBLIC, () => Promise.resolve(`other ${++loads.other}`))
      await Promise.all([shown, hidden, other].map((entry) => client.fetch(entry)))
      client.subscribe(shown)

      await client.invalidateServices(ProductService)

      expect(shown.data()).toBe('shown 2')
      expect(hidden.data()).toBe('hidden 1')
      expect(client.needsFetch(hidden, 60_000)).toBe(true)
      expect(other.data()).toBe('other 1')
      expect(client.needsFetch(other, 60_000)).toBe(false)
    })

    it('invalidating a method touches its unary and infinite responses only', async () => {
      const client = setup()
      const list = ProductService.method.listProducts
      const unary = client.ensure<unknown>(queryKey(list, {}), STAFF, () => Promise.resolve('list'))
      const infinite = client.ensure<unknown>(queryKey(list, {}, 'infinite'), STAFF, () => Promise.resolve('pages'))
      const detail = client.ensure<unknown>(queryKey(ProductService.method.getProduct, {}), STAFF, () => Promise.resolve('detail'))
      await Promise.all([unary, infinite, detail].map((entry) => client.fetch(entry)))

      await client.invalidateMethods(list)

      expect(unary.stale).toBe(true)
      expect(infinite.stale).toBe(true)
      expect(detail.stale).toBe(false)
    })

    it('a refetch after invalidation wins over the response it replaced', async () => {
      const client = setup()
      const before = deferred<string>()
      const after = deferred<string>()
      let call = 0
      const entry = client.ensure<unknown>('unary:k', STAFF, () => (call++ === 0 ? before : after).promise)
      client.subscribe(entry)
      const outdated = client.fetch(entry)

      const refetch = client.invalidateServices(ProductService)
      after.resolve('after the change')
      await refetch
      before.resolve('before the change')
      await outdated

      expect(entry.data()).toBe('after the change')
      expect(entry.fetching()).toBe(false)
    })

    it('a mutation response replaces the cached data without a request', () => {
      const client = setup()
      const entry = client.ensure<unknown>('k', STAFF, () => Promise.reject(new Error('must not load')))
      client.setData('k', 'from the mutation')
      expect(client.getData('k')).toBe('from the mutation')
      expect(entry.status()).toBe('success')
      expect(client.needsFetch(entry, 60_000)).toBe(false)
      client.setData('unknown', 'ignored')
      expect(client.size).toBe(1)
    })
  })

  describe('TransferState', () => {
    it('on the server, writes public responses into the page and never staff responses', async () => {
      const client = setup('server')
      const publicEntry = client.ensure<unknown>('unary:public', PUBLIC, () => Promise.resolve('public data'), text)
      const staffEntry = client.ensure<unknown>('unary:staff', STAFF, () => Promise.resolve('staff data'), text)
      await Promise.all([client.fetch(publicEntry), client.fetch(staffEntry)])

      const state = TestBed.inject(TransferState)
      expect(state.get(makeStateKey<JsonValue>('unary:public'), null)).toBe('public data')
      expect(state.hasKey(makeStateKey<JsonValue>('unary:staff'))).toBe(false)
    })

    it('in the browser, uses a transferred public response once and does not load it', () => {
      const client = setup()
      const state = TestBed.inject(TransferState)
      state.set(makeStateKey<JsonValue>('unary:public'), 'from the server')
      let loads = 0
      const entry = client.ensure<unknown>(
        'unary:public',
        PUBLIC,
        () => {
          loads++
          return Promise.resolve('loaded')
        },
        text,
      )
      expect(entry.data()).toBe('from the server')
      expect(entry.status()).toBe('success')
      expect(client.needsFetch(entry, 60_000)).toBe(false)
      expect(loads).toBe(0)
      expect(state.hasKey(makeStateKey<JsonValue>('unary:public'))).toBe(false)
    })

    it('in the browser, ignores transferred data for a staff service', () => {
      const client = setup()
      TestBed.inject(TransferState).set(makeStateKey<JsonValue>('unary:staff'), 'planted')
      const entry = client.ensure<unknown>('unary:staff', STAFF, () => Promise.resolve('loaded'), text)
      expect(entry.data()).toBeUndefined()
      expect(client.needsFetch(entry, 60_000)).toBe(true)
    })
  })

  describe('clear', () => {
    it('cancels every request and forgets every response of the session', async () => {
      const client = setup()
      const loaded = client.ensure<unknown>('unary:loaded', STAFF, () => Promise.resolve('private data'))
      await client.fetch(loaded)
      const gate = deferred<string>()
      let signal: AbortSignal | undefined
      const running = client.ensure<unknown>('unary:running', STAFF, (abort) => {
        signal = abort
        return gate.promise
      })
      const request = client.fetch(running)
      const generation = client.generation()

      client.clear()

      expect(signal?.aborted).toBe(true)
      expect(client.size).toBe(0)
      expect(client.generation()).toBe(generation + 1)
      expect(loaded.data()).toBeUndefined()
      expect(client.getData('unary:loaded')).toBeUndefined()
      gate.resolve('late private data')
      await request
      expect(running.data()).toBeUndefined()
    })
  })
})

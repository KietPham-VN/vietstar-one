import type { DescMessage, JsonValue } from '@bufbuild/protobuf'
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  Injector,
  makeStateKey,
  PLATFORM_ID,
  provideZonelessChangeDetection,
  signal,
  TransferState,
} from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError, type ConnectRouter, createRouterTransport, type HandlerContext } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it, vi } from 'vitest'
import { API_TRANSPORT } from '../api/api-transport'
import { injectCursorPages, injectQuery, type QueryOptions } from './query'
import { QueryClient, queryKey } from './query-client'

/*
 * Direct tests of the data loaders every page depends on (audit findings
 * WEB-01 and TST-01). They pin what the replacement of the former query cache
 * keeps: cancellation, the retry policy, invalidation that keeps the shown
 * data, protection against stale responses, TransferState for public
 * responses only, clear() at the end of a session, and keyset pagination.
 */

const getProduct = ProductService.method.getProduct
const listProducts = ProductService.method.listProducts
const getSiteContact = PublicCatalogService.method.getSiteContact

/** A promise the test settles by hand. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => (resolve = settle))
  return { promise, resolve }
}

const failure = (code: Code) => new ConnectError('simulated', code)

function setup(backend: (router: ConnectRouter) => void, platform: 'browser' | 'server' = 'browser'): QueryClient {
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

/** A query owned by its own injector, which the test can destroy like a component. */
function query<I extends DescMessage, O extends DescMessage>(options: () => QueryOptions<I, O> | null) {
  const owner = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector))
  return {
    ref: injectQuery(options, owner.get(Injector)),
    destroy: () => {
      owner.destroy()
    },
  }
}

/** Runs effects until `check` passes. */
async function until(check: () => void): Promise<void> {
  await vi.waitFor(
    () => {
      TestBed.tick()
      check()
    },
    { timeout: 2_000, interval: 5 },
  )
}

/** Lets pending responses arrive and effects run. */
async function flush(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    TestBed.tick()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

describe('injectQuery', () => {
  it('loads once, and not again when its options compute the same input', async () => {
    let loads = 0
    setup((router) =>
      router.service(ProductService, {
        getProduct: (req) => ({ product: { id: req.productId, name: `load ${String(++loads)}` } }),
      }),
    )
    const unrelated = signal(0)
    const { ref } = query(() => {
      unrelated()
      return { method: getProduct, input: { productId: 'p-1' } }
    })
    expect(ref.isPending()).toBe(true)
    await until(() => {
      expect(ref.data()?.product?.name).toBe('load 1')
    })
    unrelated.set(1)
    await flush()
    expect(loads).toBe(1)
    expect(ref.isPending()).toBe(false)
  })

  it('a new input cancels the running request, and only the new response is shown', async () => {
    const gates = new Map([
      ['p-1', deferred<string>()],
      ['p-2', deferred<string>()],
    ])
    const signals: AbortSignal[] = []
    setup((router) =>
      router.service(ProductService, {
        getProduct: async (req, ctx: HandlerContext) => {
          signals.push(ctx.signal)
          return { product: { id: req.productId, name: await gates.get(req.productId)?.promise } }
        },
      }),
    )
    const productId = signal('p-1')
    const { ref } = query(() => ({ method: getProduct, input: { productId: productId() } }))
    await until(() => {
      expect(signals).toHaveLength(1)
    })
    productId.set('p-2')
    await until(() => {
      expect(signals).toHaveLength(2)
    })
    expect(signals[0]?.aborted).toBe(true)

    gates.get('p-1')?.resolve('outdated')
    gates.get('p-2')?.resolve('current')
    await until(() => {
      expect(ref.data()?.product?.name).toBe('current')
    })
  })

  it('cancels its request when its owner is destroyed, and ignores the late response', async () => {
    const gate = deferred<string>()
    let signal: AbortSignal | undefined
    setup((router) =>
      router.service(ProductService, {
        getProduct: async (_req, ctx: HandlerContext) => {
          signal = ctx.signal
          return { product: { name: await gate.promise } }
        },
      }),
    )
    const { ref, destroy } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(signal).toBeDefined()
    })
    destroy()
    expect(signal?.aborted).toBe(true)
    gate.resolve('too late')
    await flush()
    expect(ref.data()).toBeUndefined()
  })

  it('keeps server rendering waiting until the data arrived', async () => {
    const gate = deferred<string>()
    setup(
      (router) => router.service(PublicCatalogService, { getSiteContact: async () => ({ contact: { companyName: await gate.promise } }) }),
      'server',
    )
    const { ref } = query(() => ({ method: getSiteContact, input: {} }))
    let stable = false
    void TestBed.inject(ApplicationRef)
      .whenStable()
      .then(() => (stable = true))
    await flush()
    expect(stable).toBe(false)
    gate.resolve('rendered')
    await until(() => {
      expect(stable).toBe(true)
    })
    expect(ref.data()?.contact?.companyName).toBe('rendered')
  })

  it('options returning null load nothing and are not pending', async () => {
    let loads = 0
    setup((router) => router.service(ProductService, { getProduct: () => ({ product: { name: String(++loads) } }) }))
    const { ref } = query<typeof getProduct.input, typeof getProduct.output>(() => null)
    await flush()
    expect(loads).toBe(0)
    expect(ref.isPending()).toBe(false)
  })
})

describe('retries', () => {
  it('retries an unavailable server twice, then reports the error', async () => {
    let loads = 0
    setup((router) =>
      router.service(ProductService, {
        getProduct: () => {
          loads++
          throw failure(Code.Unavailable)
        },
      }),
    )
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(ref.isError()).toBe(true)
    })
    expect(loads).toBe(3)
    expect(ConnectError.from(ref.error()).code).toBe(Code.Unavailable)
    expect(ref.isFetching()).toBe(false)
    expect(ref.isPending()).toBe(false)
  })

  it('recovers when a retry succeeds', async () => {
    const outcomes: (ConnectError | string)[] = [failure(Code.Unavailable), failure(Code.DeadlineExceeded), 'loaded']
    setup((router) =>
      router.service(ProductService, {
        getProduct: () => {
          const next = outcomes.shift()
          if (next instanceof Error) throw next
          return { product: { name: next } }
        },
      }),
    )
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(ref.data()?.product?.name).toBe('loaded')
    })
    expect(outcomes).toHaveLength(0)
    expect(ref.error()).toBeUndefined()
  })

  it.each([Code.Unauthenticated, Code.PermissionDenied, Code.InvalidArgument, Code.NotFound, Code.Internal])(
    'does not retry an error that a retry cannot change (code %s)',
    async (code) => {
      const client = setup(() => undefined)
      let loads = 0
      await expect(
        client.load(() => {
          loads++
          return Promise.reject(failure(code))
        }, new AbortController().signal),
      ).rejects.toMatchObject({ code })
      expect(loads).toBe(1)
    },
  )

  it('does not retry while rendering on the server', async () => {
    const client = setup(() => undefined, 'server')
    let loads = 0
    await expect(
      client.load(() => {
        loads++
        return Promise.reject(failure(Code.Unavailable))
      }, new AbortController().signal),
    ).rejects.toMatchObject({ code: Code.Unavailable })
    expect(loads).toBe(1)
  })

  it('an abort ends the retries', async () => {
    const client = setup(() => undefined)
    client.retryDelay = () => 60_000
    const abort = new AbortController()
    let loads = 0
    const running = client.load(() => {
      loads++
      return Promise.reject(failure(Code.Unavailable))
    }, abort.signal)
    // Waiting before the first retry.
    await new Promise((resolve) => setTimeout(resolve, 0))
    abort.abort()
    await expect(running).rejects.toMatchObject({ code: Code.Canceled })
    expect(loads).toBe(1)
  })
})

describe('invalidation', () => {
  function counting() {
    const loads = { product: 0, list: 0, contact: 0 }
    const gate = { current: undefined as ReturnType<typeof deferred<void>> | undefined }
    const client = setup((router) => {
      router.service(ProductService, {
        getProduct: async () => {
          const n = ++loads.product
          await gate.current?.promise
          return { product: { name: `product ${String(n)}` } }
        },
        listProducts: () => ({ products: [{ name: `list ${String(++loads.list)}` }] }),
      })
      router.service(PublicCatalogService, { getSiteContact: () => ({ contact: { companyName: `contact ${String(++loads.contact)}` } }) })
    })
    return { client, loads, gate }
  }

  it('invalidating a service loads again what reads it, keeping the data shown meanwhile', async () => {
    const { client, loads, gate } = counting()
    const product = query(() => ({ method: getProduct, input: { productId: 'p-1' } })).ref
    const contact = query(() => ({ method: getSiteContact, input: {} })).ref
    await until(() => {
      expect(product.data()?.product?.name).toBe('product 1')
    })
    await until(() => {
      expect(contact.data()).toBeDefined()
    })

    gate.current = deferred()
    client.invalidate(ProductService)
    await until(() => {
      expect(loads.product).toBe(2)
    })
    expect(product.data()?.product?.name).toBe('product 1')
    expect(product.isPending()).toBe(false)
    expect(product.isFetching()).toBe(true)
    gate.current.resolve()
    await until(() => {
      expect(product.data()?.product?.name).toBe('product 2')
    })
    expect(loads.contact).toBe(1)
  })

  it('invalidating a method touches that method only', async () => {
    const { client, loads } = counting()
    query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    query(() => ({ method: listProducts, input: {} }))
    await until(() => {
      expect(loads).toMatchObject({ product: 1, list: 1 })
    })
    client.invalidate(listProducts)
    await until(() => {
      expect(loads.list).toBe(2)
    })
    await flush()
    expect(loads.product).toBe(1)
  })

  it('a load after invalidation wins over the response it replaced', async () => {
    const gates = [deferred<string>(), deferred<string>()]
    let call = 0
    const client = setup((router) =>
      router.service(ProductService, { getProduct: async () => ({ product: { name: await gates[call++]?.promise } }) }),
    )
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(call).toBe(1)
    })
    client.invalidate(ProductService)
    await until(() => {
      expect(call).toBe(2)
    })
    gates[1]?.resolve('after the change')
    await until(() => {
      expect(ref.data()?.product?.name).toBe('after the change')
    })
    gates[0]?.resolve('before the change')
    await flush()
    expect(ref.data()?.product?.name).toBe('after the change')
    expect(ref.isFetching()).toBe(false)
  })

  it('refetch loads again; set shows a mutation response without a request', async () => {
    const { loads } = counting()
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(ref.data()?.product?.name).toBe('product 1')
    })
    ref.refetch()
    await until(() => {
      expect(ref.data()?.product?.name).toBe('product 2')
    })
    ref.set({ $typeName: 'vietstar.catalog.v1.GetProductResponse', product: undefined })
    await flush()
    expect(ref.data()?.product).toBeUndefined()
    expect(loads.product).toBe(2)
  })
})

describe('TransferState', () => {
  it('on the server, writes public responses into the page and never staff responses', async () => {
    setup((router) => {
      router.service(PublicCatalogService, { getSiteContact: () => ({ contact: { companyName: 'Vietstar' } }) })
      router.service(ProductService, { getProduct: () => ({ product: { name: 'staff data' } }) })
    }, 'server')
    const contact = query(() => ({ method: getSiteContact, input: {} })).ref
    const product = query(() => ({ method: getProduct, input: { productId: 'p-1' } })).ref
    await until(() => {
      expect(contact.data() && product.data()).toBeDefined()
    })

    const state = TestBed.inject(TransferState)
    expect(state.get(makeStateKey<JsonValue>(queryKey(getSiteContact, {})), null)).toEqual({ contact: { companyName: 'Vietstar' } })
    expect(state.hasKey(makeStateKey<JsonValue>(queryKey(getProduct, { productId: 'p-1' })))).toBe(false)
  })

  it('in the browser, uses a transferred public response once and does not load it', async () => {
    let loads = 0
    setup((router) =>
      router.service(PublicCatalogService, { getSiteContact: () => ({ contact: { companyName: `loaded ${String(++loads)}` } }) }),
    )
    const state = TestBed.inject(TransferState)
    const key = makeStateKey<JsonValue>(queryKey(getSiteContact, {}))
    state.set(key, { contact: { companyName: 'from the server' } })

    const { ref } = query(() => ({ method: getSiteContact, input: {} }))
    expect(ref.data()?.contact?.companyName).toBe('from the server')
    expect(ref.isPending()).toBe(false)
    await flush()
    expect(loads).toBe(0)
    expect(state.hasKey(key)).toBe(false)

    ref.refetch()
    await until(() => {
      expect(ref.data()?.contact?.companyName).toBe('loaded 1')
    })
  })

  it('in the browser, ignores transferred data for a staff service', async () => {
    setup((router) => router.service(ProductService, { getProduct: () => ({ product: { name: 'loaded' } }) }))
    TestBed.inject(TransferState).set(makeStateKey<JsonValue>(queryKey(getProduct, { productId: 'p-1' })), { product: { name: 'planted' } })
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    expect(ref.data()).toBeUndefined()
    await until(() => {
      expect(ref.data()?.product?.name).toBe('loaded')
    })
  })

  @Component({
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<p>{{ contact.data()?.contact?.companyName ?? 'đang tải' }}</p>`,
  })
  class ContactName {
    readonly contact = injectQuery(() => ({ method: getSiteContact, input: {} }))
  }

  // Regression: seeding from TransferState wrote to signals while a computed ran (NG0600), which broke every hydrated public page.
  it('a component shows the transferred response in its first render', async () => {
    let calls = 0
    setup((router) =>
      router.service(PublicCatalogService, { getSiteContact: () => ({ contact: { companyName: `API ${String(++calls)}` } }) }),
    )
    TestBed.inject(TransferState).set(makeStateKey<JsonValue>(queryKey(getSiteContact, {})), { contact: { companyName: 'Vietstar Test' } })

    const fixture = TestBed.createComponent(ContactName)
    fixture.detectChanges()
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('Vietstar Test')
    await fixture.whenStable()
    expect(calls).toBe(0)
  })
})

describe('clear', () => {
  it('cancels every request and forgets every response of the session', async () => {
    const gate = deferred<string>()
    let signal: AbortSignal | undefined
    const client = setup((router) =>
      router.service(ProductService, {
        getProduct: async (req, ctx: HandlerContext) => {
          if (req.productId === 'loaded') return { product: { name: 'private data' } }
          signal = ctx.signal
          return { product: { name: await gate.promise } }
        },
      }),
    )
    const loaded = query(() => ({ method: getProduct, input: { productId: 'loaded' } })).ref
    const running = query(() => (client.generation() === 0 ? { method: getProduct, input: { productId: 'running' } } : null)).ref
    await until(() => {
      expect(loaded.data()).toBeDefined()
    })
    await until(() => {
      expect(signal).toBeDefined()
    })

    client.clear()
    await until(() => {
      expect(signal?.aborted).toBe(true)
    })
    expect(loaded.data()?.product?.name).not.toBe('private data')
    gate.resolve('late private data')
    await flush()
    expect(running.data()).toBeUndefined()
  })
})

describe('injectCursorPages', () => {
  function pagedBackend() {
    const calls: string[] = []
    const gate = { next: undefined as ReturnType<typeof deferred<void>> | undefined }
    setup((router) =>
      router.service(ProductService, {
        listProducts: async (req) => {
          calls.push(`${req.search}:${req.pageToken}`)
          if (req.pageToken === '') return { products: [{ name: `${req.search} 1` }], nextPageToken: 'cursor-2' }
          await gate.next?.promise
          return { products: [{ name: `${req.search} 2` }], nextPageToken: '' }
        },
      }),
    )
    return { calls, gate }
  }

  function list(search: () => string) {
    const owner = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector))
    return injectCursorPages(
      () => ({
        method: listProducts,
        input: (pageToken) => ({ pageToken, pageSize: 1, search: search() }),
        nextPageToken: (page) => page.nextPageToken,
      }),
      owner.get(Injector),
    )
  }

  it('loads the next page with the cursor, keeps it, and starts again on new options', async () => {
    const { calls } = pagedBackend()
    const search = signal('ann')
    const pages = list(search)
    await until(() => {
      expect(pages.page()?.products[0]?.name).toBe('ann 1')
    })
    expect(pages.hasNext()).toBe(true)

    await pages.next()
    expect(pages.pageIndex()).toBe(1)
    expect(pages.page()?.products[0]?.name).toBe('ann 2')
    expect(pages.hasNext()).toBe(false)
    pages.previous()
    await pages.next()
    expect(calls).toEqual(['ann:', 'ann:cursor-2'])

    search.set('bob')
    await until(() => {
      expect(pages.page()?.products[0]?.name).toBe('bob 1')
    })
    expect(pages.pageIndex()).toBe(0)
    expect(pages.pages()).toHaveLength(1)
  })

  it('ignores a next page that arrives after the list was replaced', async () => {
    const { gate } = pagedBackend()
    const search = signal('ann')
    const pages = list(search)
    await until(() => {
      expect(pages.page()).toBeDefined()
    })
    gate.next = deferred()
    const next = pages.next()
    search.set('bob')
    await until(() => {
      expect(pages.page()?.products[0]?.name).toBe('bob 1')
    })
    gate.next.resolve()
    await next
    expect(pages.pageIndex()).toBe(0)
    expect(pages.pages()).toHaveLength(1)
    expect(pages.nextError()).toBeUndefined()
  })

  /** Pages `1`, `2`, … up to `last`, each naming the `version` it was read at; `hold` keeps the answers back. */
  function versioned() {
    const state = { version: 1, last: 3, hold: undefined as Promise<undefined> | undefined, fail: false }
    const calls: string[] = []
    setup((router) =>
      router.service(ProductService, {
        listProducts: async (req) => {
          const page = Number(req.pageToken || '1')
          const { version } = state
          calls.push(`${req.search}${String(page)}`)
          await state.hold
          if (state.fail) throw failure(Code.InvalidArgument)
          return {
            products: [{ name: `${req.search}${String(page)} v${String(version)}` }],
            nextPageToken: page < state.last ? String(page + 1) : '',
          }
        },
      }),
    )
    return { state, calls }
  }
  const nameOf = (pages: ReturnType<typeof list>) => pages.page()?.products[0]?.name

  it('refreshes the pages shown and stays on the page', async () => {
    const { state, calls } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    await pages.next()
    state.version = 2
    calls.length = 0
    await pages.refresh()
    expect([nameOf(pages), pages.pageIndex()]).toEqual(['p2 v2', 1])
    expect(calls).toEqual(['p1', 'p2'])
    pages.previous()
    expect(nameOf(pages)).toBe('p1 v2')

    // The last page went away meanwhile: the one before it is shown.
    await pages.next()
    state.last = 1
    await pages.refresh()
    expect([nameOf(pages), pages.pageIndex(), pages.hasNext()]).toEqual(['p1 v2', 0, false])
  })

  it('runs a refresh and a next page asked for at once one after the other, and one refresh for several', async () => {
    const { state, calls } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    state.version = 2
    const held = deferred<undefined>()
    state.hold = held.promise
    calls.length = 0
    const work = [pages.refresh(), pages.next(), pages.refresh(), pages.refresh()]
    await until(() => {
      expect(calls).toEqual(['p2'])
    })
    held.resolve(undefined)
    await Promise.all(work)
    // None of the refreshes had started, so the last one stands for them all.
    expect(calls).toEqual(['p2', 'p1', 'p2'])
    expect([nameOf(pages), pages.pageIndex(), pages.busy()]).toEqual(['p2 v2', 1, false])
  })

  it('drops a refresh of a list that was replaced', async () => {
    const { state } = versioned()
    const search = signal('a')
    const pages = list(search)
    await until(() => {
      expect(nameOf(pages)).toBe('a1 v1')
    })
    const held = deferred<undefined>()
    state.hold = held.promise
    const refresh = pages.refresh()
    state.version = 2
    search.set('b')
    held.resolve(undefined)
    await refresh
    await until(() => {
      expect(nameOf(pages)).toBe('b1 v2')
    })
  })

  it('reloads the list when a refresh fails, which shows why', async () => {
    const { state } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    state.fail = true
    await pages.refresh()
    await until(() => {
      expect(pages.isError()).toBe(true)
    })
    // Nothing is shown to refresh: the list is asked for again.
    state.fail = false
    await pages.refresh()
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
  })
})

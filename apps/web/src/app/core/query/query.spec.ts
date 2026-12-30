import type { DescMessage, JsonValue } from '@bufbuild/protobuf'
import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  createEnvironmentInjector,
  EnvironmentInjector,
  Injector,
  makeStateKey,
  signal,
  TransferState,
} from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { describe, expect, it, vi } from 'vitest'
import { deferred, failure, flush, setup, until } from '../../../testing/queries'
import { API_TRANSPORT } from '../api/api-transport'
import { injectMutation, injectQuery, type QueryOptions } from './query'
import { queryKey } from './query-client'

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

  it('reads again when no answer came, and sends a command only once', async () => {
    const lost = vi.fn(() => Promise.reject(ConnectError.from(new TypeError('Failed to fetch'))))
    setup(() => undefined)
    TestBed.inject(API_TRANSPORT).unary = lost
    const { ref } = query(() => ({ method: getProduct, input: { productId: 'p-1' } }))
    await until(() => {
      expect(ref.isError()).toBe(true)
    })
    expect(lost).toHaveBeenCalledTimes(3)
    lost.mockClear()
    const command = injectMutation(ProductService.method.archiveProduct, TestBed.inject(Injector))
    await expect(command.mutate({ productId: 'p-1' })).rejects.toMatchObject({ code: Code.Unknown })
    expect(lost).toHaveBeenCalledTimes(1)
  })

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

describe('a refresh that fails', () => {
  /** Products `p-1`, `p-2`, …; `fail` is the code the next loads end with, `hold` keeps their answers back. */
  function products() {
    const state = { loads: 0, fail: undefined as Code | undefined, hold: undefined as Promise<undefined> | undefined }
    const client = setup((router) =>
      router.service(ProductService, {
        getProduct: async ({ productId }) => {
          const load = ++state.loads
          const { fail } = state
          await state.hold
          if (fail !== undefined) throw failure(fail)
          return { product: { name: `${productId} v${String(load)}` } }
        },
      }),
    )
    const productId = signal('p-1')
    const { ref } = query(() => ({ method: getProduct, input: { productId: productId() } }))
    return { state, client, productId, ref, name: () => ref.data()?.product?.name }
  }

  it('keeps the last good data as outdated, also while it is asked for again, until an answer replaces it', async () => {
    const { state, ref, name } = products()
    await until(() => {
      expect(name()).toBe('p-1 v1')
    })
    expect(ref.isOutdated()).toBe(false)
    state.fail = Code.Internal
    ref.refetch()
    await until(() => {
      expect(ref.isError()).toBe(true)
    })
    expect([name(), ref.isOutdated(), ref.isPending()]).toEqual(['p-1 v1', true, false])

    state.fail = undefined
    const held = deferred<undefined>()
    state.hold = held.promise
    ref.refetch()
    await until(() => {
      expect(state.loads).toBe(3)
    })
    expect([name(), ref.isOutdated(), ref.isFetching()]).toEqual(['p-1 v1', true, true])
    held.resolve(undefined)
    await until(() => {
      expect(name()).toBe('p-1 v3')
    })
    expect([ref.isOutdated(), ref.isError(), state.loads]).toEqual([false, false, 3])
  })

  it.each([Code.PermissionDenied, Code.Unauthenticated, Code.NotFound])(
    'drops the data when the server refuses it (code %s)',
    async (code) => {
      const { state, ref, name } = products()
      await until(() => {
        expect(name()).toBe('p-1 v1')
      })
      state.fail = code
      ref.refetch()
      await until(() => {
        expect(ref.isError()).toBe(true)
      })
      expect([name(), ref.isOutdated()]).toEqual([undefined, false])
    },
  )

  it('never keeps the data for another input, whether that one is loading or failed', async () => {
    const { state, productId, ref, name } = products()
    await until(() => {
      expect(name()).toBe('p-1 v1')
    })
    state.fail = Code.Internal
    ref.refetch()
    await until(() => {
      expect(ref.isOutdated()).toBe(true)
    })
    productId.set('p-2')
    // At once, before anything was asked or rendered.
    expect([name(), ref.isOutdated(), ref.isPending()]).toEqual([undefined, false, true])
    await until(() => {
      expect(ref.isError()).toBe(true)
    })
    expect([name(), ref.isOutdated()]).toEqual([undefined, false])
  })

  it.each(['clear', 'accessChanged'] as const)(
    'nothing read before stays after %s, and an answer still on its way is dropped',
    async (change) => {
      const { state, client, ref, name } = products()
      await until(() => {
        expect(name()).toBe('p-1 v1')
      })
      const held = deferred<undefined>()
      state.hold = held.promise
      ref.refetch()
      await until(() => {
        expect(state.loads).toBe(2)
      })
      client[change]()
      expect([name(), ref.isPending()]).toEqual([undefined, true])
      state.hold = undefined
      await until(() => {
        expect(name()).toBe('p-1 v3')
      })
      held.resolve(undefined)
      await flush()
      expect(name()).toBe('p-1 v3')
    },
  )
})

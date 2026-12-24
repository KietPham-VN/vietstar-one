import { createEnvironmentInjector, EnvironmentInjector, Injector, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { Code, ConnectError } from '@connectrpc/connect'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { describe, expect, it } from 'vitest'
import { deferred, failure, flush, setup, until } from '../../../testing/queries'
import { injectCursorPages } from './cursor-pages'

// Keyset pagination over the data loaders: the place in the list, what is asked for, and what is never mixed.

const listProducts = ProductService.method.listProducts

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

  /** Pages `1`, `2`, … up to `last`, each naming the `version` it was read at; `hold` keeps the answers back (only page `holdAt`, if set), page `failAt` fails. */
  function versioned() {
    const state = {
      version: 1,
      last: 3,
      hold: undefined as Promise<undefined> | undefined,
      holdAt: 0,
      failAt: 0,
      code: Code.InvalidArgument,
    }
    const calls: string[] = []
    setup((router) =>
      router.service(ProductService, {
        listProducts: async (req) => {
          const page = Number(req.pageToken || '1')
          const { version } = state
          calls.push(`${req.search}${String(page)}`)
          if (!state.holdAt || state.holdAt === page) await state.hold
          if (state.failAt === page) throw failure(state.code)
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

  /** Loads the list again and waits until that ended, with new data or not. */
  async function reload(pages: ReturnType<typeof list>) {
    pages.refetch()
    expect(pages.isFetching()).toBe(true)
    await until(() => {
      expect(pages.isFetching()).toBe(false)
    })
  }

  it('loads the pages shown again and stays on the page', async () => {
    const { state, calls } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    await pages.next()
    state.version = 2
    calls.length = 0
    await reload(pages)
    expect([nameOf(pages), pages.pageIndex()]).toEqual(['p2 v2', 1])
    expect(calls).toEqual(['p1', 'p2'])
    pages.previous()
    expect(nameOf(pages)).toBe('p1 v2')

    // The last page went away meanwhile: the one before it is shown.
    await pages.next()
    state.last = 1
    await reload(pages)
    expect([nameOf(pages), pages.pageIndex(), pages.hasNext()]).toEqual(['p1 v2', 0, false])
  })

  it('keeps showing the page while the ones before it load again', async () => {
    const { state, calls } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    await pages.next()
    state.version = 2
    calls.length = 0
    const held = deferred<undefined>()
    state.hold = held.promise
    state.holdAt = 2
    pages.refetch()
    await until(() => {
      expect(calls).toEqual(['p1', 'p2'])
    })
    expect([nameOf(pages), pages.pageIndex(), pages.isPending(), pages.isFetching()]).toEqual(['p2 v1', 1, false, true])
    held.resolve(undefined)
    await until(() => {
      expect([nameOf(pages), pages.isFetching()]).toEqual(['p2 v2', false])
    })
  })

  it('drops a reload of a list that was replaced', async () => {
    const { state } = versioned()
    const search = signal('a')
    const pages = list(search)
    await until(() => {
      expect(nameOf(pages)).toBe('a1 v1')
    })
    await pages.next()
    const held = deferred<undefined>()
    state.hold = held.promise
    pages.refetch()
    TestBed.tick()
    search.set('b')
    expect([nameOf(pages), pages.isPending(), pages.pageIndex()]).toEqual([undefined, true, 0])
    held.resolve(undefined)
    await until(() => {
      expect(nameOf(pages)).toBe('b1 v1')
    })
  })

  it('does not make a new list wait for the next page of the one before it', async () => {
    const { state, calls } = versioned()
    const search = signal('a')
    const pages = list(search)
    await until(() => {
      expect(nameOf(pages)).toBe('a1 v1')
    })
    const held = deferred<undefined>()
    state.hold = held.promise
    const late = pages.next()
    await until(() => {
      expect(calls).toEqual(['a1', 'a2'])
    })
    expect(pages.busy()).toBe(true)
    state.hold = undefined
    search.set('b')
    await until(() => {
      expect(nameOf(pages)).toBe('b1 v1')
    })
    expect(pages.busy()).toBe(false)
    await pages.next()
    expect(nameOf(pages)).toBe('b2 v1')
    held.resolve(undefined)
    await late
    expect([nameOf(pages), pages.pageIndex(), pages.busy()]).toEqual(['b2 v1', 1, false])
  })

  it('keeps the page as outdated when it cannot be loaded again, and asks once for each retry', async () => {
    const { state, calls } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    await pages.next()
    calls.length = 0
    state.failAt = 1
    await reload(pages)
    expect([nameOf(pages), pages.isOutdated(), pages.isError()]).toEqual(['p2 v1', true, true])
    // The first page answers again, the one shown does not.
    state.failAt = 2
    state.version = 2
    await reload(pages)
    expect([nameOf(pages), pages.isOutdated(), pages.isError()]).toEqual(['p2 v1', true, true])
    // On the way to a good answer the page shown is still the old one, and says so.
    state.failAt = 0
    const held = deferred<undefined>()
    state.hold = held.promise
    state.holdAt = 2
    pages.refetch()
    await until(() => {
      expect(calls).toHaveLength(5)
    })
    expect([nameOf(pages), pages.isOutdated(), pages.isFetching()]).toEqual(['p2 v1', true, true])
    held.resolve(undefined)
    await until(() => {
      expect([nameOf(pages), pages.isOutdated(), pages.isError()]).toEqual(['p2 v2', false, false])
    })
    expect(calls).toEqual(['p1', 'p1', 'p2', 'p1', 'p2'])
  })

  it('shows nothing of a list the user may no longer read, whichever page says so', async () => {
    const { state } = versioned()
    const pages = list(() => 'p')
    await until(() => {
      expect(nameOf(pages)).toBe('p1 v1')
    })
    state.code = Code.PermissionDenied
    state.failAt = 2
    await pages.next()
    await flush()
    expect([pages.pages(), pages.page(), pages.isError(), pages.isOutdated()]).toEqual([[], undefined, true, false])
    expect(ConnectError.from(pages.error()).code).toBe(Code.PermissionDenied)
    state.failAt = 0
    await reload(pages)
    expect([nameOf(pages), pages.isError()]).toEqual(['p1 v1', false])
  })
})

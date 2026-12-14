import {
  type DescMessage,
  type DescMethodUnary,
  type DescService,
  fromJson,
  type JsonValue,
  type MessageInitShape,
  type MessageShape,
  toJson,
} from '@bufbuild/protobuf'
import { computed, DestroyRef, effect, inject, Injector, runInInjectionContext, signal, type Signal, untracked } from '@angular/core'
import { messageCodec, QueryClient, type QueryEntry, queryKey, type TransferCodec } from './query-client'

/** Default freshness of cached data, as the legacy QueryClient (15 s). */
export const DEFAULT_STALE_TIME = 15_000

export interface QueryOptions<I extends DescMessage, O extends DescMessage> {
  method: DescMethodUnary<I, O>
  input: MessageInitShape<I>
  /** Data younger than this is not fetched again when another reader appears. */
  staleTime?: number
}

export interface QueryRef<T> {
  readonly data: Signal<T | undefined>
  readonly error: Signal<unknown>
  readonly isPending: Signal<boolean>
  readonly isError: Signal<boolean>
  readonly isSuccess: Signal<boolean>
  readonly isFetching: Signal<boolean>
  /** When the data last arrived (epoch ms). */
  readonly updatedAt: Signal<number>
  refetch(): Promise<void>
}

function injectorOf(injector: Injector | undefined): Injector {
  return injector ?? inject(Injector)
}

/**
 * Subscribes the calling component to the entry chosen by `entryFor`: the
 * entry follows the signals `entryFor` reads, a new entry loads when needed,
 * and the subscription ends with the component (cancelling a request nobody
 * else waits for).
 */
function trackEntry<T>(
  client: QueryClient,
  entryFor: () => QueryEntry<T> | null,
  staleTime: () => number,
  injector: Injector,
): Signal<QueryEntry<T> | null> {
  const entry = computed(() => {
    client.generation()
    return entryFor()
  })
  runInInjectionContext(injector, () => {
    let subscribed: QueryEntry<T> | null = null
    effect(() => {
      const next = entry()
      untracked(() => {
        if (next === subscribed) return
        if (subscribed) client.unsubscribe(subscribed as QueryEntry<unknown>)
        subscribed = next
        if (!next) return
        client.subscribe(next as QueryEntry<unknown>)
        if (client.needsFetch(next as QueryEntry<unknown>, staleTime())) void client.fetch(next)
      })
    })
    inject(DestroyRef).onDestroy(() => {
      if (subscribed) client.unsubscribe(subscribed as QueryEntry<unknown>)
      subscribed = null
    })
  })
  return entry
}

function refOf<T>(client: QueryClient, entry: Signal<QueryEntry<T> | null>): QueryRef<T> {
  return {
    data: computed(() => entry()?.data()),
    error: computed(() => entry()?.error()),
    isPending: computed(() => entry()?.status() === 'pending'),
    isError: computed(() => entry()?.status() === 'error'),
    isSuccess: computed(() => entry()?.status() === 'success'),
    isFetching: computed(() => entry()?.fetching() ?? false),
    updatedAt: computed(() => entry()?.updatedAt() ?? 0),
    refetch: () => {
      const current = untracked(entry)
      if (!current) return Promise.resolve()
      current.stale = true
      return client.fetch(current)
    },
  }
}

/**
 * A cached unary call whose input follows signals. `options` returning `null`
 * disables the query (nothing loads, `isPending` stays false).
 */
export function injectQuery<I extends DescMessage, O extends DescMessage>(
  options: () => QueryOptions<I, O> | null,
  injector?: Injector,
): QueryRef<MessageShape<O>> {
  const resolved = injectorOf(injector)
  const client = resolved.get(QueryClient)
  const current = computed(options)
  const entry = trackEntry(
    client,
    () => {
      const opts = current()
      if (!opts) return null
      const { method, input } = opts
      return client.ensure<MessageShape<O>>(
        queryKey(method, input),
        method.parent.typeName,
        async (abort) => (await client.transport.unary(method, abort, undefined, undefined, input)).message,
        messageCodec(method.output),
      )
    },
    () => untracked(current)?.staleTime ?? DEFAULT_STALE_TIME,
    resolved,
  )
  return refOf(client, entry)
}

export interface InfiniteQueryOptions<I extends DescMessage, O extends DescMessage> extends QueryOptions<I, O> {
  /** The input field that carries the page token. */
  pageParamKey: keyof MessageInitShape<I> & string
  /** The token of the page after `last`; `undefined` when there is none. */
  getNextPageParam: (last: MessageShape<O>) => string | undefined
}

export interface InfiniteData<T> {
  pages: T[]
}

/** TransferState codec of the loaded pages of a public list. */
function infiniteCodec<O extends DescMessage>(schema: O): TransferCodec<InfiniteData<MessageShape<O>>> {
  return {
    encode: (data) => data.pages.map((page) => toJson(schema, page)),
    decode: (json) => ({ pages: (Array.isArray(json) ? json : []).map((page: JsonValue) => fromJson(schema, page)) }),
  }
}

export interface InfiniteQueryRef<T> extends QueryRef<InfiniteData<T>> {
  readonly hasNextPage: Signal<boolean>
  readonly isFetchingNextPage: Signal<boolean>
  /** Why loading a further page failed (the loaded pages stay), until the next attempt. */
  readonly fetchNextPageError: Signal<unknown>
  /** Loads the next page; resolves with its error, if any. */
  fetchNextPage(): Promise<{ error?: unknown; pages: number }>
}

/**
 * A cursor-paginated list: pages accumulate as `fetchNextPage` loads them.
 * Refetching (or invalidation) loads the same number of pages again from the
 * first, so an index into the pages stays valid.
 */
export function injectInfiniteQuery<I extends DescMessage, O extends DescMessage>(
  options: () => InfiniteQueryOptions<I, O> | null,
  injector?: Injector,
): InfiniteQueryRef<MessageShape<O>> {
  const resolved = injectorOf(injector)
  const client = resolved.get(QueryClient)
  const current = computed(options)
  const nextFetching = signal(false)
  const nextError = signal<unknown>(undefined)
  const pageInput = (opts: InfiniteQueryOptions<I, O>, token: string): MessageInitShape<I> => ({
    ...opts.input,
    [opts.pageParamKey]: token,
  })

  const entry = trackEntry(
    client,
    () => {
      const opts = current()
      if (!opts) return null
      const { method } = opts
      return client.ensure<InfiniteData<MessageShape<O>>>(
        queryKey(method, opts.input, 'infinite'),
        method.parent.typeName,
        async (abort, previous) => {
          // Reload as many pages as were loaded, from the first.
          const count = Math.max(1, previous?.pages.length ?? 1)
          const pages: MessageShape<O>[] = []
          let token = ''
          for (let index = 0; index < count; index++) {
            const page = (await client.transport.unary(method, abort, undefined, undefined, pageInput(opts, token))).message
            pages.push(page)
            const next = opts.getNextPageParam(page)
            if (!next) break
            token = next
          }
          return { pages }
        },
        infiniteCodec(method.output),
      )
    },
    () => untracked(current)?.staleTime ?? DEFAULT_STALE_TIME,
    resolved,
  )
  const base = refOf(client, entry)

  const hasNextPage = computed(() => {
    const opts = current()
    const pages = base.data()?.pages
    const last = pages?.[pages.length - 1]
    return Boolean(opts && last && opts.getNextPageParam(last))
  })

  // A new list (other filters) starts without the previous list's page error.
  effect(
    () => {
      entry()
      untracked(() => {
        nextError.set(undefined)
      })
    },
    { injector: resolved },
  )

  async function fetchNextPage(): Promise<{ error?: unknown; pages: number }> {
    const opts = untracked(current)
    const target = untracked(entry)
    const loaded = untracked(base.data)
    const last = loaded?.pages[loaded.pages.length - 1]
    if (!opts || !target || !loaded || !last) return { pages: loaded?.pages.length ?? 0 }
    const token = opts.getNextPageParam(last)
    if (!token) return { pages: loaded.pages.length }
    nextFetching.set(true)
    nextError.set(undefined)
    try {
      const page = (await client.transport.unary(opts.method, undefined, undefined, undefined, pageInput(opts, token))).message
      const now = target.data()
      // The list was reloaded or replaced meanwhile: keep what it shows.
      if (now !== loaded) return { pages: now?.pages.length ?? 0 }
      const next = { pages: [...loaded.pages, page] }
      target.data.set(next)
      return { pages: next.pages.length }
    } catch (error) {
      nextError.set(error)
      return { error, pages: loaded.pages.length }
    } finally {
      nextFetching.set(false)
    }
  }

  return {
    ...base,
    hasNextPage,
    isFetchingNextPage: nextFetching.asReadonly(),
    fetchNextPageError: nextError.asReadonly(),
    fetchNextPage,
  }
}

export interface MutationRef<I extends DescMessage, O extends DescMessage> {
  readonly isPending: Signal<boolean>
  readonly error: Signal<unknown>
  readonly data: Signal<MessageShape<O> | undefined>
  /** Calls the RPC; rejects with its error, which also stays in `error` until `reset`. */
  mutate(input: MessageInitShape<I>, options?: { timeoutMs?: number }): Promise<MessageShape<O>>
  reset(): void
}

/** A command RPC: not cached, with its progress and error as signals. */
export function injectMutation<I extends DescMessage, O extends DescMessage>(
  method: DescMethodUnary<I, O>,
  injector?: Injector,
): MutationRef<I, O> {
  const client = injectorOf(injector).get(QueryClient)
  const pending = signal(false)
  const error = signal<unknown>(undefined)
  const data = signal<MessageShape<O> | undefined>(undefined)
  return {
    isPending: pending.asReadonly(),
    error: error.asReadonly(),
    data: data.asReadonly(),
    async mutate(input, options) {
      pending.set(true)
      error.set(undefined)
      try {
        const response = await client.transport.unary(method, undefined, options?.timeoutMs, undefined, input)
        data.set(response.message)
        return response.message
      } catch (failure) {
        error.set(failure)
        throw failure
      } finally {
        pending.set(false)
      }
    },
    reset() {
      error.set(undefined)
      data.set(undefined)
    },
  }
}

/** Marks every cached response of the given services as stale and refetches the ones on screen. */
export function invalidateServices(client: QueryClient, ...services: DescService[]): Promise<void> {
  return client.invalidateServices(...services)
}

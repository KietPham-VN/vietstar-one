import { type DescMessage, type DescMethodUnary, type MessageInitShape, type MessageShape, toJson } from '@bufbuild/protobuf'
import {
  computed,
  DestroyRef,
  inject,
  Injector,
  linkedSignal,
  resource,
  signal,
  type Signal,
  untracked,
  type WritableSignal,
} from '@angular/core'
import { API_TRANSPORT } from '../api/api-transport'
import { PUBLIC_SERVICES } from '../api/transport'
import { QueryClient, queryKey } from './query-client'

export interface QueryOptions<I extends DescMessage, O extends DescMessage> {
  method: DescMethodUnary<I, O>
  input: MessageInitShape<I>
}

export interface QueryRef<T> {
  readonly data: Signal<T | undefined>
  readonly error: Signal<unknown>
  /** Nothing to show yet: the first load (or the load after the input changed) is running. */
  readonly isPending: Signal<boolean>
  readonly isError: Signal<boolean>
  /** A request is running, also while the data of an earlier one is shown. */
  readonly isFetching: Signal<boolean>
  /** Loads again; the data shown stays until the response replaces it. */
  readonly refetch: () => void
  /** Shows `data` (e.g. a mutation's response) until the next load. */
  readonly set: (data: T) => void
}

/** What one load depends on: its key, plus everything that makes it load again. */
interface Request<I extends DescMessage, O extends DescMessage> extends QueryOptions<I, O> {
  readonly key: string
  readonly versions: readonly number[]
}

function sameRequest<I extends DescMessage, O extends DescMessage>(a: Request<I, O> | undefined, b: Request<I, O> | undefined): boolean {
  if (!a || !b) return a === b
  return a.key === b.key && a.versions.every((version, index) => version === b.versions[index])
}

/**
 * A unary call whose input follows signals, as an Angular `resource()` owned
 * by the calling component: a new input cancels the running request and
 * loads; `invalidate` and `refetch` load again while the previous data stays
 * shown; the session's end (`QueryClient.clear`) drops the data. Transient
 * failures are retried in the browser. A public response the server rendered
 * with is shown at once during hydration and not loaded again. `options`
 * returning `null` disables the query (nothing loads, `isPending` stays false).
 */
export function injectQuery<I extends DescMessage, O extends DescMessage>(
  options: () => QueryOptions<I, O> | null,
  injector: Injector = inject(Injector),
): QueryRef<MessageShape<O>> {
  const client = injector.get(QueryClient)
  const transport = injector.get(API_TRANSPORT)
  const refetches = signal(0)

  const request = computed<Request<I, O> | undefined>(
    () => {
      const current = options()
      if (!current) return undefined
      const { method } = current
      return {
        ...current,
        key: queryKey(method, current.input),
        versions: [client.generation(), client.revision(method.parent), client.revision(method), refetches()],
      }
    },
    { equal: sameRequest },
  )
  const isPublic = (call: Request<I, O>) => PUBLIC_SERVICES.has(call.method.parent.typeName)
  // The response the server rendered with; only the first request can find one.
  const transferred = computed(() => {
    const call = request()
    return call && isPublic(call) ? client.takeTransferred(call.key, call.method.output) : undefined
  })

  const loaded = resource({
    params: () => (transferred() ? undefined : request()),
    loader: async ({ params: call, abortSignal }) => {
      const data = await client.load(
        async (signal) => (await transport.unary(call.method, signal, undefined, undefined, call.input)).message,
        abortSignal,
      )
      if (isPublic(call)) client.transfer(call.key, toJson(call.method.output, data))
      return data
    },
    injector,
  })

  // Kept while the same input loads again, so invalidation does not blank the screen.
  const data = linkedSignal<{ key?: string; generation: number; loading: boolean; value?: MessageShape<O> }, MessageShape<O> | undefined>({
    source: () => ({
      key: request()?.key,
      generation: client.generation(),
      loading: loaded.isLoading(),
      value: (loaded.hasValue() ? loaded.value() : undefined) ?? transferred(),
    }),
    computation: (next, previous) => {
      if (next.value !== undefined || !next.loading || !previous) return next.value
      const same = previous.source.key === next.key && previous.source.generation === next.generation
      return same ? previous.value : undefined
    },
  })

  return {
    data,
    error: computed(() => loaded.error()),
    isPending: computed(() => request() !== undefined && data() === undefined && loaded.status() !== 'error'),
    isError: computed(() => loaded.status() === 'error'),
    isFetching: computed(() => loaded.isLoading()),
    refetch: () => {
      refetches.update((count) => count + 1)
    },
    set: (value) => {
      loaded.set(value)
    },
  }
}

export interface CursorPagesOptions<I extends DescMessage, O extends DescMessage> {
  method: DescMethodUnary<I, O>
  /** The input of the page at `pageToken` ('' for the first). */
  input: (pageToken: string) => MessageInitShape<I>
  /** The cursor of the page after `page`; empty on the last page. */
  nextPageToken: (page: MessageShape<O>) => string
}

/** What the cursor footer reads of a paginated list. */
export interface Pager {
  readonly pageIndex: Signal<number>
  readonly hasPrevious: Signal<boolean>
  readonly hasNext: Signal<boolean>
  readonly busy: Signal<boolean>
  readonly nextError: Signal<unknown>
  next(): Promise<void>
  previous(): void
}

/**
 * A cursor-paginated list (keyset only: the server knows no offsets). The
 * first page is a query (loading, error, invalidation as `injectQuery`); each
 * further page is loaded once with the cursor of the page before it and kept,
 * so going back makes no request. The page index advances only after the next
 * page has loaded: a failed load keeps the current page, its records and the
 * cursor, and reports the error so the user can retry. New options (filters,
 * search, page size) or a reloaded first page start again from page one.
 */
export class CursorPages<Page> implements Pager {
  /** Every page loaded so far, from the first. */
  readonly pages: WritableSignal<Page[]>
  /** 0-based index of the page shown. */
  readonly pageIndex: WritableSignal<number>
  /** Why the last attempt to load the next page failed, until the next attempt. */
  readonly nextError: WritableSignal<unknown>
  readonly busy = signal(false)
  readonly page: Signal<Page | undefined>
  readonly hasPrevious: Signal<boolean>
  readonly hasNext: Signal<boolean>
  readonly isPending: Signal<boolean>
  readonly isError: Signal<boolean>
  readonly error: Signal<unknown>
  readonly refetch: () => void

  constructor(
    first: QueryRef<Page>,
    private readonly tokenAfter: (page: Page) => string,
    private readonly load: (pageToken: string, signal: AbortSignal) => Promise<Page>,
    private readonly abort: AbortSignal,
  ) {
    this.pages = linkedSignal(() => {
      const page = first.data()
      return page === undefined ? [] : [page]
    })
    this.pageIndex = linkedSignal(() => {
      first.data()
      return 0
    })
    this.nextError = linkedSignal<unknown>(() => {
      first.data()
      return undefined
    })
    this.page = computed(() => this.pages()[this.pageIndex()])
    this.hasPrevious = computed(() => this.pageIndex() > 0)
    this.hasNext = computed(() => {
      const pages = this.pages()
      const last = pages.at(-1)
      return this.pageIndex() < pages.length - 1 || (last !== undefined && this.tokenAfter(last) !== '')
    })
    this.isPending = first.isPending
    this.isError = first.isError
    this.error = first.error
    this.refetch = first.refetch
  }

  async next(): Promise<void> {
    const from = this.pageIndex()
    const pages = this.pages()
    this.nextError.set(undefined)
    if (from < pages.length - 1) {
      this.pageIndex.set(from + 1)
      return
    }
    const last = pages.at(-1)
    const token = last === undefined ? '' : this.tokenAfter(last)
    if (!token || this.busy()) return
    this.busy.set(true)
    try {
      const page = await this.load(token, this.abort)
      // The list was reloaded or replaced meanwhile: keep what it shows.
      if (untracked(this.pages) !== pages) return
      this.pages.set([...pages, page])
      this.pageIndex.set(from + 1)
    } catch (error) {
      if (!this.abort.aborted && untracked(this.pages) === pages) this.nextError.set(error)
    } finally {
      this.busy.set(false)
    }
  }

  previous(): void {
    this.nextError.set(undefined)
    this.pageIndex.update((index) => Math.max(0, index - 1))
  }
}

/** A cursor-paginated list whose options follow signals (see CursorPages); the input's `pageToken` carries the cursor. */
export function injectCursorPages<I extends DescMessage, O extends DescMessage>(
  options: () => CursorPagesOptions<I, O> | null,
  injector: Injector = inject(Injector),
): CursorPages<MessageShape<O>> {
  const client = injector.get(QueryClient)
  const transport = injector.get(API_TRANSPORT)
  const current = computed(options)
  // Without options (`null`) nothing is asked, as for `injectQuery`.
  const first = injectQuery(() => {
    const now = current()
    return now ? { method: now.method, input: now.input('') } : null
  }, injector)
  const listed = (): CursorPagesOptions<I, O> => {
    const now = untracked(current)
    if (!now) throw new Error('no list to page')
    return now
  }
  const abort = new AbortController()
  injector.get(DestroyRef).onDestroy(() => {
    abort.abort()
  })
  return new CursorPages(
    first,
    (page) => listed().nextPageToken(page),
    (pageToken, signal) => {
      const { method, input } = listed()
      return client.load(
        async (abortSignal) => (await transport.unary(method, abortSignal, undefined, undefined, input(pageToken))).message,
        signal,
      )
    },
    abort.signal,
  )
}

export interface MutationRef<I extends DescMessage, O extends DescMessage> {
  readonly isPending: Signal<boolean>
  readonly error: Signal<unknown>
  readonly data: Signal<MessageShape<O> | undefined>
  /** Calls the RPC; rejects with its error, which also stays in `error` until `reset`. */
  mutate(input: MessageInitShape<I>, options?: { timeoutMs?: number }): Promise<MessageShape<O>>
  reset(): void
}

/** A command RPC: never retried, with its progress and error as signals. */
export function injectMutation<I extends DescMessage, O extends DescMessage>(
  method: DescMethodUnary<I, O>,
  injector: Injector = inject(Injector),
): MutationRef<I, O> {
  const transport = injector.get(API_TRANSPORT)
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
        const response = await transport.unary(method, undefined, options?.timeoutMs, undefined, input)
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

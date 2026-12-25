import type { DescMessage, DescMethodUnary, MessageInitShape, MessageShape } from '@bufbuild/protobuf'
import { computed, DestroyRef, effect, inject, Injector, linkedSignal, type Signal, untracked, type WritableSignal } from '@angular/core'
import { API_TRANSPORT } from '../api/api-transport'
import { injectQuery, type QueryRef, withdraws } from './query'
import { QueryClient } from './query-client'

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
  /** The first page of new criteria is loading. */
  readonly isPending: Signal<boolean>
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
 * search, page size) start again from page one. The same list loaded again
 * keeps its place: the page shown stays until the pages up to it are loaded
 * after the new first one (`follow`), or stays as outdated when that fails.
 */
export class CursorPages<Page> implements Pager {
  /** Every page loaded so far, from the first. */
  readonly pages: WritableSignal<Page[]>
  /** 0-based index of the page shown. */
  readonly pageIndex: WritableSignal<number>
  /** Why the last attempt to load the next page failed, until the next attempt. */
  readonly nextError: WritableSignal<unknown>
  readonly busy: WritableSignal<boolean>
  /** The list is a frame of its own (headers, footer), which stays while the rows of new criteria load (`vs-query-state`). */
  readonly keepsFrame = true
  readonly page: Signal<Page | undefined>
  readonly hasPrevious: Signal<boolean>
  readonly hasNext: Signal<boolean>
  readonly isPending: Signal<boolean>
  readonly isError: Signal<boolean>
  readonly isOutdated: Signal<boolean>
  readonly isFetching: Signal<boolean>
  readonly error: Signal<unknown>
  readonly refetch: () => void
  /** The first page of the same list, loaded again while a further page is shown: `follow` loads the others after it. */
  readonly reloaded: Signal<Page | undefined>

  /** Why the pages after a reloaded first one did not load, or that the user may no longer read the list. */
  private readonly failure: WritableSignal<unknown>
  /** The loads after the first page `turnOf`, one at a time: each starts from what the one before it left. */
  private turn: Promise<void> = Promise.resolve()
  private turnOf: Page | undefined

  constructor(
    private readonly first: QueryRef<Page>,
    private readonly tokenAfter: (page: Page) => string,
    private readonly load: (pageToken: string, signal: AbortSignal) => Promise<Page>,
    private readonly abort: AbortSignal,
  ) {
    const source = () => ({ scope: first.scope(), page: first.data() })
    type Source = ReturnType<typeof source>
    this.pageIndex = linkedSignal<Source, number>({
      source,
      computation: (next, previous) => (next.page !== undefined && previous && previous.source.scope === next.scope ? previous.value : 0),
    })
    this.pages = linkedSignal<Source, Page[]>({
      source,
      computation: (next, previous) => {
        if (next.page === undefined) return []
        const keeps = previous && previous.source.scope === next.scope && previous.value.length > 0 && untracked(this.pageIndex) > 0
        return keeps ? previous.value : [next.page]
      },
    })
    this.busy = linkedSignal({ source, computation: () => false })
    this.nextError = linkedSignal<Source, unknown>({ source, computation: () => undefined })
    this.failure = linkedSignal<Source, unknown>({ source, computation: () => undefined })
    this.reloaded = computed(() => {
      const page = first.data()
      return page === this.pages()[0] ? undefined : page
    })
    this.page = computed(() => this.pages()[this.pageIndex()])
    this.hasPrevious = computed(() => this.pageIndex() > 0)
    this.hasNext = computed(() => {
      const pages = this.pages()
      const last = pages.at(-1)
      return this.pageIndex() < pages.length - 1 || (last !== undefined && this.tokenAfter(last) !== '')
    })
    this.isPending = first.isPending
    this.isError = computed(() => first.isError() || this.failure() !== undefined)
    // A first page that answers again does not make the further page shown current: the ones up to it have to follow.
    this.isOutdated = linkedSignal<{ scope?: string; failed: boolean; waiting: boolean }, boolean>({
      source: () => ({
        scope: first.scope(),
        failed: first.isOutdated() || (this.failure() !== undefined && this.pages().length > 0),
        waiting: this.pages().length > 0 && this.reloaded() !== undefined,
      }),
      computation: (next, previous) =>
        next.failed || (next.waiting && previous !== undefined && previous.source.scope === next.scope && previous.value),
    })
    this.isFetching = computed(() => first.isFetching() || (this.reloaded() !== undefined && this.failure() === undefined))
    this.error = computed(() => first.error() ?? this.failure())
    this.refetch = first.refetch
  }

  async next(): Promise<void> {
    this.nextError.set(undefined)
    if (this.advance() || !this.tokenAfterLast() || this.busy()) return
    const list = this.first.data()
    this.busy.set(true)
    await this.inTurn(list, () => this.loadNext(list))
    if (this.first.data() === list) this.busy.set(false)
  }

  /** Loads the pages up to the one shown after the `reloaded` first page, then shows them in place of the ones before. */
  async follow(): Promise<void> {
    const list = this.reloaded()
    // After a failure or a refusal the first page is still the one from before: it brings nothing back.
    if (list !== undefined && this.failure() === undefined) await this.inTurn(list, () => this.loadUpToShown(list))
  }

  previous(): void {
    this.nextError.set(undefined)
    this.pageIndex.update((index) => Math.max(0, index - 1))
  }

  /** Shows the next page when it is loaded already. */
  private advance(): boolean {
    if (this.pageIndex() >= this.pages().length - 1) return false
    this.pageIndex.update((index) => index + 1)
    return true
  }

  private tokenAfterLast(): string {
    const last = this.pages().at(-1)
    return last === undefined ? '' : this.tokenAfter(last)
  }

  /** Runs `load` after the ones before it on the same `list`; what an earlier list still waits for holds nothing up. */
  private inTurn(list: Page | undefined, load: () => Promise<void>): Promise<void> {
    if (this.turnOf !== list) this.turn = Promise.resolve()
    this.turnOf = list
    this.turn = this.turn.then(load)
    return this.turn
  }

  /** `list` is the first page when it was asked for: once the list was reloaded or replaced, what it shows is kept. */
  private async loadNext(list: Page | undefined): Promise<void> {
    if (this.first.data() !== list || this.advance()) return
    const token = this.tokenAfterLast()
    if (!token) return
    try {
      const page = await this.load(token, this.abort)
      if (this.first.data() !== list) return
      this.pages.update((pages) => [...pages, page])
      this.advance()
    } catch (error) {
      this.failed(list, error, this.nextError)
    }
  }

  private async loadUpToShown(list: Page): Promise<void> {
    if (this.first.data() !== list) return
    const pages = [list]
    try {
      for (let token = this.tokenAfter(list); token && pages.length <= this.pageIndex();) {
        const page = await this.load(token, this.abort)
        if (this.first.data() !== list) return
        pages.push(page)
        token = this.tokenAfter(page)
      }
    } catch (error) {
      this.failed(list, error, this.failure)
      return
    }
    this.pages.set(pages)
    this.pageIndex.update((index) => Math.min(index, pages.length - 1))
  }

  private failed(list: Page | undefined, error: unknown, reason: WritableSignal<unknown>): void {
    if (this.abort.aborted || this.first.data() !== list) return
    if (!withdraws(error)) {
      reason.set(error)
      return
    }
    this.pages.set([])
    this.pageIndex.set(0)
    this.failure.set(error)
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
  const pages = new CursorPages(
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
  effect(
    () => {
      if (pages.reloaded() !== undefined) untracked(() => void pages.follow())
    },
    { injector },
  )
  return pages
}

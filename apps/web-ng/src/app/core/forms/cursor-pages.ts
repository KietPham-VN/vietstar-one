import { computed, effect, type Injector, signal, type Signal, untracked } from '@angular/core'

/** The parts of an infinite query that page-by-page navigation needs. */
export interface InfinitePagesQuery<Page> {
  data: Signal<{ pages: Page[] } | undefined>
  hasNextPage: Signal<boolean>
  isFetchingNextPage: Signal<boolean>
  fetchNextPage: () => Promise<{ error?: unknown; pages: number }>
}

/**
 * Page-by-page navigation over a cursor-paginated infinite query. The page
 * index advances only after the next page has loaded: a failed load keeps
 * the current page, its records and the cursor, and reports the error so
 * the user can retry. Filters and search live in the URL and are untouched.
 * Never offset pagination: the server only knows cursors.
 */
export class CursorPages<Page> {
  /** 0-based index of the page shown. */
  readonly pageIndex = signal(0)
  /** Why the last attempt to load the next page failed, until the next attempt. */
  readonly nextError = signal<unknown>(undefined)
  readonly page: Signal<Page | undefined>
  readonly hasPrevious: Signal<boolean>
  readonly hasNext: Signal<boolean>
  readonly busy: Signal<boolean>

  constructor(private readonly query: InfinitePagesQuery<Page>) {
    const pages = computed(() => query.data()?.pages ?? [])
    this.page = computed(() => pages()[this.pageIndex()])
    this.hasPrevious = computed(() => this.pageIndex() > 0)
    this.hasNext = computed(() => this.pageIndex() < pages().length - 1 || query.hasNextPage())
    this.busy = query.isFetchingNextPage
  }

  async next(): Promise<void> {
    const from = this.pageIndex()
    this.nextError.set(undefined)
    const loaded = this.query.data()?.pages.length ?? 0
    if (from < loaded - 1) {
      this.pageIndex.set(from + 1)
      return
    }
    const result = await this.query.fetchNextPage()
    if (result.error !== undefined) {
      this.nextError.set(result.error)
      return
    }
    if (result.pages > from + 1) this.pageIndex.set(from + 1)
  }

  previous(): void {
    this.nextError.set(undefined)
    this.pageIndex.update((index) => Math.max(0, index - 1))
  }

  /** Back to the first page, e.g. when the filters or the page size change. */
  reset(): void {
    this.nextError.set(undefined)
    this.pageIndex.set(0)
  }
}

/**
 * CursorPages over `query`, back on the first page whenever `resetKey`
 * changes (other filters, search or page size). Call in an injection context
 * or pass an injector.
 */
export function cursorPagesFor<Page>(query: InfinitePagesQuery<Page>, resetKey: () => unknown, injector?: Injector): CursorPages<Page> {
  const pages = new CursorPages(query)
  effect(
    () => {
      resetKey()
      untracked(() => {
        pages.reset()
      })
    },
    injector ? { injector } : undefined,
  )
  return pages
}

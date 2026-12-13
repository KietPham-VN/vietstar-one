import { useState } from 'react'

/** The parts of a TanStack infinite query that page-by-page navigation needs. */
export interface InfinitePagesQuery<Page> {
  data?: { pages: Page[] }
  hasNextPage: boolean
  isFetchingNextPage: boolean
  fetchNextPage: () => Promise<{ isError: boolean; error: unknown; data?: { pages: Page[] } }>
}

export interface CursorPages<Page> {
  /** 0-based index of the page shown. */
  pageIndex: number
  page: Page | undefined
  hasPrevious: boolean
  hasNext: boolean
  busy: boolean
  /** Why the last attempt to load the next page failed, until the next attempt. */
  nextError: unknown
  next: () => Promise<void>
  previous: () => void
}

/**
 * Page-by-page navigation over a cursor-paginated infinite query. The page
 * index advances only after the next page has loaded: a failed load keeps
 * the current page, its records and the cursor, and reports the error so
 * the user can retry. Filters and search live in the URL and are untouched.
 */
export function useCursorPages<Page>(query: InfinitePagesQuery<Page>): CursorPages<Page> {
  const [pageIndex, setPageIndex] = useState(0)
  const [nextError, setNextError] = useState<unknown>(undefined)
  const pages = query.data?.pages ?? []

  async function next() {
    const from = pageIndex
    setNextError(undefined)
    if (from < pages.length - 1) {
      setPageIndex(from + 1)
      return
    }
    const result = await query.fetchNextPage()
    if (result.isError) {
      setNextError(result.error ?? new Error('The next page did not load.'))
      return
    }
    if ((result.data?.pages.length ?? 0) > from + 1) setPageIndex(from + 1)
  }

  return {
    pageIndex,
    page: pages[pageIndex],
    hasPrevious: pageIndex > 0,
    hasNext: pageIndex < pages.length - 1 || query.hasNextPage,
    busy: query.isFetchingNextPage,
    nextError,
    next,
    previous: () => {
      setNextError(undefined)
      setPageIndex((index) => Math.max(0, index - 1))
    },
  }
}

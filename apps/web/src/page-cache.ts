/** A rendered response, read whole: what the renderer sends and what the cache keeps. */
export interface RenderedPage {
  readonly status: number
  readonly headers: readonly (readonly [string, string])[]
  readonly body: Uint8Array<ArrayBuffer>
  /** The body compressed once with gzip, for the clients that accept it (compressed-page.ts). */
  readonly gzip?: Uint8Array<ArrayBuffer>
  /** A strong validator of the body, without quotes; the gzip copy's is this with `.gz` (compressed-page.ts). */
  readonly etag?: string
}

/** What a page holds in memory: its body and its compressed copy. */
function weight(page: RenderedPage): number {
  return page.body.byteLength + (page.gzip?.byteLength ?? 0)
}

export interface PageCacheOptions {
  /**
   * The catalog's current revision (the backend's /internal/catalog-revision), or undefined when it cannot be read:
   * then nothing is cached or served from the cache.
   */
  readonly revision: () => Promise<string | undefined>
  /** Monotonic clock in milliseconds (performance.now). */
  readonly now?: () => number
  readonly maxEntries?: number
  readonly maxBytes?: number
  /** Upper bound on an entry's age, for changes the revision does not see. */
  readonly maxAgeMs?: number
}

interface Entry {
  readonly revision: string
  readonly page: RenderedPage
  readonly storedAt: number
}

/** Statuses worth keeping: a page and the "not found" page. Errors (503 when the API is down) are rendered again. */
const CACHEABLE = new Set([200, 404])

/**
 * Rendered public pages, keyed by address and the catalog revision. A request is answered from the cache only with a
 * revision read after the request arrived, so a page is never older than the last committed catalog change: staff
 * who publish or archive a product and reload see the change at once, as with the Rust server, which rendered every
 * request. Concurrent requests share one revision read and one render per address. Entries are bounded by count,
 * bytes and age, and the least recently used go first.
 */
export class PageCache {
  private readonly entries = new Map<string, Entry>()
  private readonly renders = new Map<string, Promise<RenderedPage | undefined>>()
  private reading: { readonly startedAt: number; readonly value: Promise<string | undefined> } | undefined
  private queued: Promise<string | undefined> | undefined
  private bytes = 0
  private readonly now: () => number
  private readonly maxEntries: number
  private readonly maxBytes: number
  private readonly maxAgeMs: number

  constructor(private readonly options: PageCacheOptions) {
    this.now = options.now ?? (() => performance.now())
    this.maxEntries = options.maxEntries ?? 512
    this.maxBytes = options.maxBytes ?? 16 * 1024 * 1024
    this.maxAgeMs = options.maxAgeMs ?? 5 * 60_000
  }

  /** Number of pages kept, for tests. */
  get size(): number {
    return this.entries.size
  }

  /**
   * The page for `key`: from the cache when it holds one for the current revision, otherwise from `render` (shared
   * with concurrent requests for the same key). `arrivedAt` is when the request arrived (`now()` clock). `render`
   * resolving to undefined means "not a page" (the caller passes the request on) and is never kept.
   */
  async page(key: string, arrivedAt: number, render: () => Promise<RenderedPage | undefined>): Promise<RenderedPage | undefined> {
    const revision = await this.revisionSince(arrivedAt)
    // Without a revision nothing is kept, but requests that arrive together still share one render.
    if (revision === undefined) return this.shared(`\n${key}`, render)

    const entry = this.entries.get(key)
    if (entry?.revision === revision && this.now() - entry.storedAt <= this.maxAgeMs) {
      this.entries.delete(key)
      this.entries.set(key, entry)
      return entry.page
    }

    return this.shared(`${revision}\n${key}`, () =>
      render().then((page) => {
        if (page && CACHEABLE.has(page.status)) this.store(key, { revision, page, storedAt: this.now() })
        return page
      }),
    )
  }

  /** One render per `flight` at a time: requests that arrive while it runs get its result. */
  private async shared(flight: string, render: () => Promise<RenderedPage | undefined>): Promise<RenderedPage | undefined> {
    const running = this.renders.get(flight)
    if (running) return running
    const rendering = render()
    this.renders.set(flight, rendering)
    try {
      return await rendering
    } finally {
      this.renders.delete(flight)
    }
  }

  /**
   * A revision read that started no earlier than `since`: the one in flight if it started after the request arrived,
   * otherwise the next one, which starts when the current one ends and serves every request that waited for it. At
   * most one read is in flight and one queued, however many requests arrive.
   */
  private revisionSince(since: number): Promise<string | undefined> {
    const current = this.reading
    if (!current) return this.startReading().value
    if (current.startedAt >= since) return current.value
    this.queued ??= current.value.then(() => {
      this.queued = undefined
      return this.startReading().value
    })
    return this.queued
  }

  private startReading(): { readonly startedAt: number; readonly value: Promise<string | undefined> } {
    const reading = { startedAt: this.now(), value: this.options.revision().catch(() => undefined) }
    this.reading = reading
    void reading.value.finally(() => {
      if (this.reading === reading) this.reading = undefined
    })
    return reading
  }

  private store(key: string, entry: Entry): void {
    const size = weight(entry.page)
    if (size > this.maxBytes) return
    this.remove(key)
    this.entries.set(key, entry)
    this.bytes += size
    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries && this.bytes <= this.maxBytes) break
      this.remove(oldest)
    }
  }

  private remove(key: string): void {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.bytes -= weight(entry.page)
  }
}

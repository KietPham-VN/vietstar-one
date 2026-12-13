import {
  type DescMessage,
  type DescMethodUnary,
  type DescService,
  fromJson,
  type JsonValue,
  type MessageInitShape,
  type MessageShape,
  toJson,
  toJsonString,
  create,
} from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { inject, Injectable, makeStateKey, PendingTasks, PLATFORM_ID, signal, TransferState, type WritableSignal } from '@angular/core'
import { isPlatformServer } from '@angular/common'
import { API_TRANSPORT } from '../api/api-transport'
import { PUBLIC_SERVICES } from '../api/transport'
import { shouldRetry } from '../errors'

/**
 * A small cache of RPC responses, the application's replacement for
 * TanStack Query / Connect-Query:
 *
 * - deduplication: one request per key at a time, shared by every reader;
 * - cancellation: a request nobody reads any more is aborted;
 * - staleness: data younger than `staleTime` is not fetched again;
 * - invalidation by service after a mutation (`invalidateServices`);
 * - retries of transient failures only (`shouldRetry`);
 * - `clear()` drops everything when the session ends.
 *
 * During server rendering each request is a pending task, so the page is
 * serialized once the data arrived, and public responses travel to the
 * browser through TransferState so hydration does not fetch them again.
 * One instance per application, so the server never shares state between
 * requests.
 */

export type QueryStatus = 'pending' | 'success' | 'error'

export interface QueryEntry<T> {
  readonly key: string
  readonly service: string
  readonly data: WritableSignal<T | undefined>
  readonly error: WritableSignal<unknown>
  readonly status: WritableSignal<QueryStatus>
  /** A request is running (first load or refetch). */
  readonly fetching: WritableSignal<boolean>
  /** When the data last arrived (epoch ms); 0 before. */
  readonly updatedAt: WritableSignal<number>
  stale: boolean
  subscribers: number
  inflight: { promise: Promise<void>; controller: AbortController } | undefined
  /** Loads the data; replaced by the latest reader so it always has the current input. */
  load: (signal: AbortSignal, current: T | undefined) => Promise<T>
  /** Converts the data for TransferState (public unary queries only). */
  readonly transfer: TransferCodec<T> | undefined
}

export interface TransferCodec<T> {
  encode: (data: T) => JsonValue
  decode: (json: JsonValue) => T
}

/** Cache key of a unary call: service, method and the canonical JSON of the input. */
export function queryKey<I extends DescMessage, O extends DescMessage>(
  method: DescMethodUnary<I, O>,
  input: MessageInitShape<I>,
  kind = 'unary',
): string {
  return `${kind}:${method.parent.typeName}/${method.name}:${toJsonString(method.input, create(method.input, input))}`
}

/** TransferState codec of a unary response. */
export function messageCodec<O extends DescMessage>(schema: O): TransferCodec<MessageShape<O>> {
  return {
    encode: (data) => toJson(schema, data),
    decode: (json) => fromJson(schema, json),
  }
}

function isAbort(error: unknown): boolean {
  return ConnectError.from(error).code === Code.Canceled
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new ConnectError('aborted', Code.Canceled))
    })
  })

@Injectable({ providedIn: 'root' })
export class QueryClient {
  readonly transport = inject(API_TRANSPORT)
  private readonly entries = new Map<string, QueryEntry<unknown>>()
  private readonly generationSignal = signal(0)
  /** Changes on every `clear()`, so readers look their entries up again. */
  readonly generation = this.generationSignal.asReadonly()
  private readonly pendingTasks = inject(PendingTasks)
  private readonly transferState = inject(TransferState)
  private readonly server = isPlatformServer(inject(PLATFORM_ID))
  /** Delay before the n-th retry; tests shorten it. */
  retryDelay = (attempt: number) => Math.min(1_000 * 2 ** attempt, 30_000)

  /** The entry for `key`, created (and seeded from TransferState in the browser) on first use. */
  ensure<T>(key: string, service: string, load: QueryEntry<T>['load'], transfer?: TransferCodec<T>): QueryEntry<T> {
    const existing = this.entries.get(key) as QueryEntry<T> | undefined
    if (existing) {
      existing.load = load
      return existing
    }
    const codec = transfer && PUBLIC_SERVICES.has(service) ? transfer : undefined
    // Entries are created while a computed runs (the query's key follows
    // signals), where writing to a signal is not allowed: data transferred
    // from the server becomes the signals' initial values instead.
    const transferred = !this.server && codec ? this.takeTransferred(key, codec) : undefined
    const entry: QueryEntry<T> = {
      key,
      service,
      data: signal<T | undefined>(transferred?.data),
      error: signal<unknown>(undefined),
      status: signal<QueryStatus>(transferred ? 'success' : 'pending'),
      fetching: signal(false),
      updatedAt: signal(transferred ? Date.now() : 0),
      stale: !transferred,
      subscribers: 0,
      inflight: undefined,
      load,
      transfer: codec,
    }
    this.entries.set(key, entry as QueryEntry<unknown>)
    return entry
  }

  /** The response the server rendered with for `key`, removed from TransferState so it is used once. */
  private takeTransferred<T>(key: string, codec: TransferCodec<T>): { data: T } | undefined {
    const stateKey = makeStateKey<JsonValue>(key)
    const json = this.transferState.get(stateKey, null)
    if (json === null) return undefined
    this.transferState.remove(stateKey)
    return { data: codec.decode(json) }
  }

  /** Whether `entry` should load now: never loaded, invalidated, or older than `staleTime`. */
  needsFetch(entry: QueryEntry<unknown>, staleTime: number): boolean {
    if (entry.inflight) return false
    return entry.status() !== 'success' || entry.stale || Date.now() - entry.updatedAt() > staleTime
  }

  /** Loads `entry`, joining a request already running for it. */
  fetch<T>(entry: QueryEntry<T>): Promise<void> {
    if (entry.inflight) return entry.inflight.promise
    const controller = new AbortController()
    entry.fetching.set(true)
    const run = async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          const data = await entry.load(controller.signal, entry.data())
          if (controller.signal.aborted) return
          entry.data.set(data)
          entry.error.set(undefined)
          entry.status.set('success')
          entry.updatedAt.set(Date.now())
          entry.stale = false
          if (this.server && entry.transfer) this.transferState.set(makeStateKey<JsonValue>(entry.key), entry.transfer.encode(data))
          return
        } catch (error) {
          if (controller.signal.aborted || isAbort(error)) return
          if (!this.server && shouldRetry(attempt, error)) {
            try {
              await sleep(this.retryDelay(attempt), controller.signal)
              continue
            } catch {
              return
            }
          }
          entry.error.set(error)
          entry.status.set('error')
          return
        }
      }
    }
    // A pending task keeps server rendering waiting until the data arrived.
    const done = this.pendingTasks.add()
    const promise = run().finally(() => {
      done()
      // A newer request (after invalidation) owns the flags now.
      if (entry.inflight && entry.inflight.controller !== controller) return
      entry.inflight = undefined
      entry.fetching.set(false)
    })
    entry.inflight = { promise, controller }
    return promise
  }

  /** A reader starts using `entry`. */
  subscribe(entry: QueryEntry<unknown>): void {
    entry.subscribers++
  }

  /** A reader stops using `entry`; a request nobody waits for is cancelled. */
  unsubscribe(entry: QueryEntry<unknown>): void {
    entry.subscribers = Math.max(0, entry.subscribers - 1)
    if (entry.subscribers === 0 && entry.inflight && !this.server) {
      entry.inflight.controller.abort()
      entry.inflight = undefined
      entry.fetching.set(false)
      // A cancelled first load has nothing to show; the next reader loads again.
      if (entry.status() === 'pending') entry.stale = true
    }
  }

  /** Replaces the cached data of `key`, e.g. with a mutation's response. */
  setData(key: string, data: unknown): void {
    const entry = this.entries.get(key)
    if (!entry) return
    entry.data.set(data)
    entry.error.set(undefined)
    entry.status.set('success')
    entry.updatedAt.set(Date.now())
    entry.stale = false
  }

  /** The cached data of `key`, if any. */
  getData(key: string): unknown {
    return this.entries.get(key)?.data()
  }

  /**
   * Marks every cached response of the given services as stale and refetches
   * the ones on screen; the others load again when next shown.
   */
  async invalidateServices(...services: DescService[]): Promise<void> {
    const names = new Set(services.map((service) => service.typeName))
    const refetches: Promise<void>[] = []
    for (const entry of this.entries.values()) {
      if (!names.has(entry.service)) continue
      entry.stale = true
      if (entry.subscribers > 0) {
        entry.inflight?.controller.abort()
        entry.inflight = undefined
        refetches.push(this.fetch(entry))
      }
    }
    await Promise.all(refetches)
  }

  /**
   * Like `invalidateServices`, for the responses of the given methods only
   * (unary and infinite), e.g. the product lists after a product changed.
   */
  async invalidateMethods(...methods: { name: string; parent: { typeName: string } }[]): Promise<void> {
    const prefixes = methods.flatMap((method) => ['unary', 'infinite'].map((kind) => `${kind}:${method.parent.typeName}/${method.name}:`))
    const refetches: Promise<void>[] = []
    for (const entry of this.entries.values()) {
      if (!prefixes.some((prefix) => entry.key.startsWith(prefix))) continue
      entry.stale = true
      if (entry.subscribers > 0) {
        entry.inflight?.controller.abort()
        entry.inflight = undefined
        refetches.push(this.fetch(entry))
      }
    }
    await Promise.all(refetches)
  }

  /** Drops every cached response and cancels every request: nothing of the previous session stays in memory. */
  clear(): void {
    for (const entry of this.entries.values()) {
      entry.inflight?.controller.abort()
      entry.inflight = undefined
      entry.fetching.set(false)
      entry.data.set(undefined)
      entry.error.set(undefined)
      entry.status.set('pending')
      entry.stale = true
    }
    this.entries.clear()
    this.generationSignal.update((value) => value + 1)
  }

  /** Number of cached entries; for tests. */
  get size(): number {
    return this.entries.size
  }
}

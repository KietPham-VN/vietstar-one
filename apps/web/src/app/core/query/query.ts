import { type DescMessage, type DescMethodUnary, type MessageInitShape, type MessageShape, toJson } from '@bufbuild/protobuf'
import { computed, inject, Injector, linkedSignal, resource, signal, type Signal } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { API_TRANSPORT } from '../api/api-transport'
import { PUBLIC_SERVICES } from '../api/transport'
import { hasCode } from '../errors'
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
  /** The last load failed; `data` then holds what the one before it answered, if `isOutdated`. */
  readonly isError: Signal<boolean>
  /** `data` is from before a load that failed, until a load succeeds. */
  readonly isOutdated: Signal<boolean>
  /** A request is running, also while the data of an earlier one is shown. */
  readonly isFetching: Signal<boolean>
  /** What the data belongs to: the input, the session and the user's access. Data of one is never shown for another. */
  readonly scope: Signal<string | undefined>
  /** Loads again; the data shown stays until the response replaces it. */
  readonly refetch: () => void
  /** Shows `data` (e.g. a mutation's response) until the next load. */
  readonly set: (data: T) => void
}

/** What one load depends on: its key, plus everything that makes it load again. */
interface Request<I extends DescMessage, O extends DescMessage> extends QueryOptions<I, O> {
  readonly key: string
  readonly scope: string
  readonly versions: readonly number[]
}

/** The server no longer lets this session see what it showed before, or it is gone: nothing of it stays. */
export function withdraws(error: unknown): boolean {
  return [Code.Unauthenticated, Code.PermissionDenied, Code.NotFound].some((code) => hasCode(error, code))
}

function sameRequest<I extends DescMessage, O extends DescMessage>(a: Request<I, O> | undefined, b: Request<I, O> | undefined): boolean {
  if (!a || !b) return a === b
  return a.scope === b.scope && a.versions.every((version, index) => version === b.versions[index])
}

/**
 * A unary call whose input follows signals, as an Angular `resource()` owned
 * by the calling component: a new input cancels the running request and
 * loads; `invalidate` and `refetch` load again while the previous data stays
 * shown, also when that load fails (`isOutdated`), unless the server refuses
 * it; the session's end (`QueryClient.clear`) and a change of the user's
 * access drop the data. Transient failures are retried in the browser. A public response the server rendered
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
      const key = queryKey(method, current.input)
      return {
        ...current,
        key,
        scope: `${client.scope()} ${key}`,
        versions: [client.revision(method.parent), client.revision(method), refetches()],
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

  const scope = computed(() => request()?.scope)
  // Kept while the same input loads again, and when that fails, so neither blanks the screen.
  const shown = linkedSignal<
    { scope?: string; loading: boolean; error: unknown; value?: MessageShape<O> },
    { data?: MessageShape<O>; outdated: boolean }
  >({
    source: () => ({
      scope: scope(),
      loading: loaded.isLoading(),
      error: loaded.error(),
      value: (loaded.hasValue() ? loaded.value() : undefined) ?? transferred(),
    }),
    computation: (next, previous) => {
      if (next.value !== undefined) return { data: next.value, outdated: false }
      if (!previous?.value.data || previous.source.scope !== next.scope || withdraws(next.error)) return { outdated: false }
      if (next.loading) return previous.value
      return next.error === undefined ? { outdated: false } : { data: previous.value.data, outdated: true }
    },
  })
  const data = computed(() => shown().data)

  return {
    data,
    error: computed(() => loaded.error()),
    isPending: computed(() => request() !== undefined && data() === undefined && loaded.status() !== 'error'),
    isError: computed(() => loaded.status() === 'error'),
    isOutdated: computed(() => shown().outdated),
    scope,
    isFetching: computed(() => loaded.isLoading()),
    refetch: () => {
      refetches.update((count) => count + 1)
    },
    set: (value) => {
      loaded.set(value)
    },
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

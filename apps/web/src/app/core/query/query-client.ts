import {
  create,
  type DescMessage,
  type DescMethodUnary,
  fromJson,
  type JsonValue,
  type MessageInitShape,
  toJsonString,
} from '@bufbuild/protobuf'
import { Code, ConnectError } from '@connectrpc/connect'
import { computed, inject, Injectable, makeStateKey, PLATFORM_ID, signal, TransferState, type WritableSignal } from '@angular/core'
import { isPlatformServer } from '@angular/common'
import { shouldRetry } from '../errors'

/** A service (`typeName`) or one of its methods, as invalidation names them. */
export interface QueryTarget {
  readonly typeName?: string
  readonly name?: string
  readonly parent?: { readonly typeName: string }
}

/** Revision name of a service, or of one method (`Service/Method`). */
function targetName(target: QueryTarget): string {
  return target.parent ? `${target.parent.typeName}/${target.name ?? ''}` : (target.typeName ?? '')
}

/** Key of a unary call: service, method and the canonical JSON of the input (also its TransferState key). */
export function queryKey<I extends DescMessage, O extends DescMessage>(method: DescMethodUnary<I, O>, input: MessageInitShape<I>): string {
  return `unary:${method.parent.typeName}/${method.name}:${toJsonString(method.input, create(method.input, input))}`
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new ConnectError('aborted', Code.Canceled))
    })
  })

/**
 * What the pages' data loaders (`injectQuery`, `injectCursorPages`) share:
 *
 * - a revision per service and per method, which `invalidate` advances after
 *   a mutation so every loader on screen that reads it loads again;
 * - the session generation, which `clear()` advances when the session ends,
 *   so no response of the previous session stays shown or in memory;
 * - the access of the user, which `accessChanged()` advances: what was read
 *   with other permissions is dropped and read again;
 * - the retry policy (transient failures only, never while server rendering);
 * - TransferState for public responses: the server writes them into the page
 *   and the browser takes each one once, in place of its first load.
 *
 * The loaders themselves are Angular resources owned by the components, so
 * nothing outlives its component and the server never shares state between
 * requests.
 */
@Injectable({ providedIn: 'root' })
export class QueryClient {
  private readonly revisions = new Map<string, WritableSignal<number>>()
  private readonly generationSignal = signal(0)
  /** Changes on every `clear()`. */
  readonly generation = this.generationSignal.asReadonly()
  private readonly access = signal(0)
  /** The session and the permissions a response was read with: under another one it is not shown. */
  readonly scope = computed(() => `${String(this.generation())}.${String(this.access())}`)
  private readonly transferState = inject(TransferState)
  readonly server = isPlatformServer(inject(PLATFORM_ID))
  /** Delay before the n-th retry; tests shorten it. */
  retryDelay = (attempt: number) => Math.min(1_000 * 2 ** attempt, 30_000)

  /** The current revision of a service or method; reading it in a reactive context tracks it. */
  revision(target: QueryTarget | string): number {
    const name = typeof target === 'string' ? target : targetName(target)
    let revision = this.revisions.get(name)
    if (!revision) {
      revision = signal(0)
      this.revisions.set(name, revision)
    }
    return revision()
  }

  /** Every loader that reads one of these services or methods loads again; the data it shows stays until then. */
  invalidate(...targets: QueryTarget[]): void {
    for (const target of targets) {
      const name = targetName(target)
      const revision = this.revisions.get(name)
      if (revision) revision.update((value) => value + 1)
      else this.revisions.set(name, signal(1))
    }
  }

  /** The session ended: every loader drops its data and cancels its request. */
  clear(): void {
    this.generationSignal.update((value) => value + 1)
  }

  /** The user's permissions changed: every loader drops its data and loads again. */
  accessChanged(): void {
    this.access.update((value) => value + 1)
  }

  /** Runs `load`, retrying transient failures in the browser; an abort ends the retries. */
  async load<T>(load: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await load(signal)
      } catch (error) {
        if (signal.aborted || this.server || !shouldRetry(attempt, error)) throw error
        await sleep(this.retryDelay(attempt), signal)
      }
    }
  }

  /** On the server: puts a public response into the rendered page. */
  transfer(key: string, json: JsonValue): void {
    if (this.server) this.transferState.set(makeStateKey<JsonValue>(key), json)
  }

  /** In the browser: the response the server rendered with for `key`, removed so it is used once. */
  takeTransferred<O extends DescMessage>(key: string, schema: O) {
    if (this.server) return undefined
    const stateKey = makeStateKey<JsonValue>(key)
    const json = this.transferState.get(stateKey, null)
    if (json === null) return undefined
    this.transferState.remove(stateKey)
    return fromJson(schema, json)
  }
}

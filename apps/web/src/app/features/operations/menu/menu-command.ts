import { computed, effect, inject, Injector, type Signal, signal, untracked, type WritableSignal } from '@angular/core'
import type { DescMessage, DescMethodUnary, MessageInitShape, MessageShape } from '@bufbuild/protobuf'
import { Code } from '@connectrpc/connect'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzMessageService } from 'ng-zorro-antd/message'
import { EditBaseline } from '../../../core/forms/edit-baseline'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { injectMutation, type MutationRef } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'

/** The menu commands' refusals in the words of the screen (ConcurrencyConflict is Aborted, a duplicate name AlreadyExists). */
export const MENU_ERRORS: Partial<Record<Code, string>> = {
  // No claim that the latest data loaded: the read that follows a refusal can fail too, and says so itself.
  [Code.Aborted]: 'Thực đơn vừa được thay đổi ở nơi khác. Kiểm tra dữ liệu mới nhất rồi làm lại.',
  [Code.AlreadyExists]: 'Tên này đã được dùng. Chọn tên khác.',
}

/** One menu command of a screen, with the idempotency key its retries share. */
export interface MenuCommand<I extends DescMessage, O extends DescMessage> {
  readonly mutation: MutationRef<I, O>
  /**
   * Sends `input`; on success confirms with `done`. The menus load again after any answer, so a refusal (a conflict
   * above all) shows the state the server has. Resolves to the response, or `undefined` when the command failed (its
   * error stays in `mutation.error`).
   */
  run(input: MessageInitShape<I>, done: string): Promise<MessageShape<O> | undefined>
}

export function injectMenuCommand<I extends DescMessage, O extends DescMessage>(
  method: DescMethodUnary<I, O>,
  injector: Injector = inject(Injector),
): MenuCommand<I, O> {
  const mutation = injectMutation(method, injector)
  const queryClient = injector.get(QueryClient)
  const notify = injector.get(NzMessageService)
  const key = new IdempotencyKey()
  return {
    mutation,
    async run(input, done) {
      try {
        const response = await key.run(fingerprintOf(input), (idempotencyKey) => mutation.mutate({ ...input, idempotencyKey }))
        notify.success(done)
        return response
      } catch {
        return undefined
      } finally {
        queryClient.invalidate(MenuService)
      }
    },
  }
}

/**
 * The edit baseline (ChangedElsewhereAlert) of a draft held in a signal. Every read of the saved record is a background
 * read, checked for changes made elsewhere, whatever is in flight: only `accept`, with a save's own response, adopts
 * values as this form's. `dirty` compares the draft with the values the baseline last accepted, not with a record that
 * may be stale after a failed read.
 */
export class DraftBaseline<T> extends EditBaseline<T> {
  private readonly accepted = signal('')
  readonly dirty: Signal<boolean>

  constructor(draft: WritableSignal<T>) {
    super({
      values: () => draft(),
      // Never: a read that arrives during a save may carry someone else's change.
      submitting: () => false,
      reset: (values) => {
        draft.set(values)
        this.accepted.set(fingerprintOf(values))
      },
    })
    this.dirty = computed(() => this.accepted() !== '' && fingerprintOf(draft()) !== this.accepted())
  }

  /** Adopts a save's response: its values replace the draft, and its version is the next save's. */
  accept(values: T, version: bigint): void {
    this.sync(values, version)
    this.discard()
  }
}

/** A DraftBaseline synced with the saved record: `saved` gives its values as the draft holds them and its version. */
export function injectDraftBaseline<T>(
  draft: WritableSignal<T>,
  saved: () => { values: T; version: bigint } | undefined,
): DraftBaseline<T> {
  const baseline = new DraftBaseline(draft)
  effect(() => {
    const record = saved()
    if (record) {
      untracked(() => {
        baseline.sync(record.values, record.version)
      })
    }
  })
  return baseline
}

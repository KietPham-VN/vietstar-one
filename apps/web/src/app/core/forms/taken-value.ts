import { computed, signal, type Signal } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { hasCode } from '../errors'

/**
 * A value that must be unique, such as a name or a code. The server answers a second one with AlreadyExists and names no
 * field, so the form does: `text` is shown at the field, instead of an alert above the form, while it holds that value.
 */
export class TakenValue {
  private readonly refused = signal<string | undefined>(undefined)
  /** The error to show at the field. */
  readonly error: Signal<string | undefined>

  constructor(
    private readonly value: () => string,
    text: string,
  ) {
    this.error = computed(() => (this.refused() === this.value() ? text : undefined))
  }

  /**
   * Call after each answer to `command`, sent with the value `sent`: takes over its error if the value is taken, and
   * forgets an earlier one. When the field holds another value by then, the error stays the alert's.
   */
  settle(command: { error: Signal<unknown>; reset: () => void }, sent: string): void {
    const taken = hasCode(command.error(), Code.AlreadyExists) && sent === this.value()
    this.refused.set(taken ? sent : undefined)
    if (taken) command.reset()
  }
}

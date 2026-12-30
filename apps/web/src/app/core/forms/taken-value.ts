import { computed, linkedSignal, type Signal } from '@angular/core'
import { Code } from '@connectrpc/connect'
import { hasCode } from '../errors'

/**
 * A value that must be unique, such as a name or a code. The server answers a second one with AlreadyExists and names no
 * field, so the form does: `text` is shown at the field, instead of an alert above the form, until the value changes.
 */
export class TakenValue {
  private readonly shown
  /** The error to show at the field. */
  readonly error: Signal<string | undefined>

  constructor(
    value: () => unknown,
    private readonly text: string,
  ) {
    this.shown = linkedSignal<unknown, string | undefined>({ source: computed(value), computation: () => undefined })
    this.error = this.shown.asReadonly()
  }

  /** Takes over the failure of `command`, if it is this one. */
  claim(command: { error: Signal<unknown>; reset: () => void }): void {
    if (!hasCode(command.error(), Code.AlreadyExists)) return
    command.reset()
    this.shown.set(this.text)
  }
}

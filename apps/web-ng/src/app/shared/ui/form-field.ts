import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { formatTimestamp } from '../../core/format/format'

/**
 * Label, control, hint and inline Vietnamese error of one form field. The
 * control is projected and must carry `[id]="for"` and, while an error
 * shows, `aria-invalid` and `aria-describedby` = `errorId(for)`.
 */
@Component({
  selector: 'vs-form-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1.5' },
  template: `
    <label [for]="for()" class="block text-label-lg text-foreground">
      {{ label() }}
      @if (required()) {
        <span class="text-error" aria-hidden="true">*</span>
      }
    </label>
    <ng-content />
    @if (error()) {
      <p [id]="for() + '-error'" role="alert" class="text-body-sm text-error">{{ error() }}</p>
    } @else if (hint()) {
      <p [id]="for() + '-hint'" class="text-body-sm text-muted">{{ hint() }}</p>
    }
  `,
})
export class FormFieldFrame {
  readonly label = input.required<string>()
  readonly for = input.required<string>()
  readonly error = input<string>()
  readonly hint = input<string>()
  readonly required = input(false)
}

/** `aria-describedby` of a control inside a `vs-form-field`. */
export function describedBy(id: string, error: string | undefined, hint?: string): string | null {
  if (error) return `${id}-error`
  return hint ? `${id}-hint` : null
}

/** A timestamp in Vietnamese format, kept on one line. */
@Component({
  selector: 'vs-date-time',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'whitespace-nowrap tabular-nums' },
  template: `{{ text() }}`,
})
export class DateTime {
  readonly value = input<Timestamp | undefined>()
  protected text = () => formatTimestamp(this.value())
}

/** An expiry, or "never" when there is none. */
@Component({
  selector: 'vs-expiry',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DateTime],
  template: `
    @if (value()) {
      <vs-date-time [value]="value()" />
    } @else {
      <span class="text-muted">Không giới hạn</span>
    }
  `,
})
export class Expiry {
  readonly value = input<Timestamp | undefined>()
}

/** The parts of a Signal Forms field state an inline error needs. */
export interface ErrorSource {
  touched: () => boolean
  errors: () => readonly { message?: string }[]
}

/** The first error message of a field once the user has left it (or tried to submit). */
export function shownError(state: ErrorSource): string | undefined {
  return state.touched() ? state.errors().find((error) => error.message)?.message : undefined
}

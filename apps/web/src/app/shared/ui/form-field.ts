import { afterRenderEffect, ChangeDetectionStrategy, Component, ElementRef, inject, input } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import { formatTimestamp } from '../../core/format/format'

/**
 * Label, control, hint and inline Vietnamese error of one form field. The
 * control is projected and must carry `[id]="for"` and, while an error
 * shows, `aria-invalid` and `aria-describedby` = `errorId(for)`. A required
 * field's asterisk stays outside the label, so the label (the control's
 * accessible name) is exactly `label`; the control gets `aria-required`
 * (as 213da57:apps/web's FormField).
 */
@Component({
  selector: 'vs-form-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1.5' },
  template: `
    <span class="block">
      <label [for]="for()" class="text-label-lg text-foreground"
        >{{ label() }}@if (context()) {<span class="sr-only">, {{ context() }}</span>}
      </label>
      @if (required()) {
        <span class="ml-0.5 text-label-lg text-error" aria-hidden="true">*</span>
      }
    </span>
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
  /** Read out after the label where the same label repeats on the page, such as the day and the interval of a time. */
  readonly context = input<string>()
  readonly error = input<string>()
  readonly hint = input<string>()
  readonly required = input(false)

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

  constructor() {
    // Browser only (after rendering): the projected control is not this component's own template.
    afterRenderEffect(() => {
      const control = this.host.nativeElement.querySelector(`#${CSS.escape(this.for())}`)
      if (this.required()) control?.setAttribute('aria-required', 'true')
      else control?.removeAttribute('aria-required')
    })
  }
}

/**
 * A button or a choice in a row of fields, level with their controls: below the place of a label, whatever message stands
 * under a field beside it.
 */
@Component({
  selector: 'vs-beside-fields',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1.5' },
  template: `
    <span class="block" aria-hidden="true">&nbsp;</span>
    <div class="flex min-h-9 items-center"><ng-content /></div>
  `,
})
export class BesideFields {}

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
  /** The zone to show the time in; the device's own by default. */
  readonly timeZone = input<string>()
  protected text = () => formatTimestamp(this.value(), this.timeZone())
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

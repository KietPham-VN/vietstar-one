import {
  afterNextRender,
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
} from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NzTimePickerModule } from 'ng-zorro-antd/time-picker'
import { dateToTime, parseTime, timeToDate } from '../../core/format/time-of-day'

/**
 * A wall-clock time (`HH:mm`), typed or chosen in NG-ZORRO's time picker, which works on the `Date` of the device; here a
 * time is a text, so the device's zone and clock changes have no part in it. What was typed is taken when the field is
 * left or on Enter. The picker empties a field it cannot read: such a text is given to the form as it is, for its error
 * to name.
 */
@Component({
  selector: 'vs-time-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzTimePickerModule],
  host: {
    class: 'block',
    '(input)': 'typed = textOf($event)',
    // Enter takes the time; without this it would also submit the form, with the time before it.
    '(keydown.enter)': '$event.preventDefault()',
    '(keyup.enter)': 'commit($event)',
    '(focusout)': 'leave($event)',
  },
  template: `
    <nz-time-picker
      class="w-full tabular-nums"
      nzFormat="HH:mm"
      nzPlaceHolder="--:--"
      nzPopupClassName="vs-time-panel"
      [nzId]="controlId()"
      [nzAllowEmpty]="false"
      [nzDefaultOpenValue]="midnight"
      [nzStatus]="invalid() ? 'error' : ''"
      [ngModel]="date()"
      (ngModelChange)="pick($event)"
      (nzOpenChange)="$event && preparePanel()"
    />
  `,
})
export class TimePicker {
  /** The `id` of the text field, for its `<label for>`. */
  readonly controlId = input.required<string>()
  /** The time (`HH:mm`); empty for none. */
  readonly time = input.required<string>()
  readonly invalid = input(false)
  /** The `id` of the text that describes the field, such as its error. */
  readonly describedBy = input<string | null>(null)
  /** The new time, or the text that is not one. */
  readonly timeChange = output<string>()

  protected readonly date = computed(() => timeToDate(this.time()))
  /** Where an empty field opens. The picker writes the first choice into this object, so each field has its own. */
  protected readonly midnight = timeToDate('00:00') ?? undefined
  /** What the user typed and has not left yet. */
  protected typed: string | undefined
  /** The panel's button was pressed: the picker takes the focus from its field, though the user has not left it. */
  private confirmed = false

  private readonly injector = inject(Injector)

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement
    // The picker has no inputs for its text field's attributes.
    afterRenderEffect(() => {
      const field = host.querySelector('input')
      field?.setAttribute('aria-invalid', String(this.invalid()))
      const description = this.describedBy()
      if (description) field?.setAttribute('aria-describedby', description)
      else field?.removeAttribute('aria-describedby')
    })
  }

  /** The panel's columns scroll, but the picker gives them neither a tab stop nor a name. */
  protected preparePanel(): void {
    this.confirmed = false
    afterNextRender(
      {
        write: () => {
          // The panel of the field before may still be there, closing.
          for (const panel of document.querySelectorAll('.vs-time-panel')) {
            for (const [index, column] of panel.querySelectorAll('.ant-picker-time-panel-column').entries()) {
              column.setAttribute('tabindex', '0')
              column.setAttribute('aria-label', index === 0 ? 'Giờ' : 'Phút')
            }
            // Capturing, so that it is known before the picker acts on the press.
            panel.querySelector('.ant-picker-ok')?.addEventListener('click', () => (this.confirmed = true), { capture: true })
          }
        },
      },
      { injector: this.injector },
    )
  }

  /** After the panel's button the focus goes back to the field, and nothing around it hears that it was gone. */
  protected leave(event: FocusEvent): void {
    this.commit(event)
    if (!this.confirmed) return
    this.confirmed = false
    event.stopPropagation()
    const field = event.target
    if (field instanceof HTMLElement)
      afterNextRender(
        {
          read: () => {
            field.focus()
          },
        },
        { injector: this.injector },
      )
  }

  protected textOf(event: Event): string | undefined {
    return event.target instanceof HTMLInputElement ? event.target.value : undefined
  }

  protected pick(date: Date | null): void {
    // It reports "no time" for an unreadable text too; what was typed says which of the two it is.
    if (!date) return
    const time = dateToTime(date)
    // Left with a text it cannot read, the picker reports the time it had before: that text is still to be taken.
    if (this.typed !== undefined && parseTime(this.typed) === time) this.typed = undefined
    this.change(time)
  }

  protected commit(event: Event): void {
    const typed = this.typed
    // A choice in the panel, or Escape, has replaced what was typed.
    if (typed === undefined || this.textOf(event) !== typed) return
    this.typed = undefined
    this.change(parseTime(typed) ?? typed.trim())
  }

  private change(time: string): void {
    if (time !== this.time()) this.timeChange.emit(time)
  }
}

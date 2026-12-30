import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core'
import { DayPicker, dayToDate } from './day-picker'
import { TimePicker } from './time-picker'

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}$/

/** The instant of a `YYYY-MM-DDTHH:mm` value in the device's time zone; nothing for an incomplete or impossible one. */
export function readDateTime(value: string): Date | undefined {
  const day = DATE_TIME.exec(value)?.[1]
  const instant = new Date(value)
  return day && dayToDate(day) && !Number.isNaN(instant.getTime()) ? instant : undefined
}

/**
 * A day (`dd/mm/yyyy`) and a time (24 hours) as one value, `YYYY-MM-DDTHH:mm`, whatever the language of the browser. Both
 * can be typed. The value is empty without a day; with one part missing, or with a text that is no time, it is one
 * that `readDateTime` does not read, for the form to explain. It binds as a value (`[(value)]`) or to a Signal Forms
 * field (`[formField]`).
 */
@Component({
  selector: 'vs-date-time-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPicker, TimePicker],
  // Enter takes what was typed; without this it would also submit the form, with the value before it.
  host: { class: 'flex flex-wrap gap-2', '(keydown.enter)': '$event.preventDefault()' },
  template: `
    <vs-day-picker
      [controlId]="controlId()"
      [day]="day()"
      [max]="max()?.slice(0, 10) ?? ''"
      [clearable]="clearable()"
      [disabled]="disabled()"
      [invalid]="invalid()"
      [describedBy]="describedBy()"
      (dayChange)="value.set($event && $event + 'T' + time())"
    />
    <label class="sr-only" [for]="controlId() + '-time'">{{ timeLabel() }}</label>
    <vs-time-picker
      class="w-28"
      [controlId]="controlId() + '-time'"
      [time]="time()"
      [disabled]="disabled()"
      [invalid]="invalid()"
      [describedBy]="describedBy()"
      (timeChange)="value.set(day() + 'T' + $event)"
    />
  `,
})
export class DateTimePicker {
  /** The `id` of the day's text field, for its `<label for>`. */
  readonly controlId = input.required<string>()
  /** The name of the time's field, such as "Giờ nhận hàng"; the label outside names the day's. */
  readonly timeLabel = input.required<string>()
  readonly value = model.required<string>()
  /** The last value whose day can be chosen, if there is a limit. The form checks the time. */
  readonly max = input<string>()
  /** Whether the day, and the time with it, can be emptied. */
  readonly clearable = input(false, { transform: booleanAttribute })
  /** NG-ZORRO's pickers ignore a disabled fieldset around them. */
  readonly disabled = input(false)
  readonly invalid = input(false)
  /** The `id` of the text that describes the fields, such as their error. */
  readonly describedBy = input<string | null>(null)

  private readonly split = computed(() => Math.max(this.value().indexOf('T'), 0))
  protected readonly day = computed(() => this.value().slice(0, this.split()))
  protected readonly time = computed(() => this.value().slice(this.split() + 1))
}

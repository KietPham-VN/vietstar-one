import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NzDatePickerModule } from 'ng-zorro-antd/date-picker'
import { describePickerField } from './picker-field'

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

/** Local midnight of a `YYYY-MM-DD` day; nothing for an empty or impossible one. */
export function dayToDate(day: string): Date | null {
  const match = DAY.exec(day)
  if (!match) return null
  const [year = 0, month = 1, date = 1] = match.slice(1).map(Number)
  // Not `new Date(year, …)`, which reads the years 0 to 99 as 1900 to 1999.
  const value = new Date(0)
  value.setFullYear(year, month - 1, date)
  value.setHours(0, 0, 0, 0)
  // An impossible day rolls over into another one, and so does a day the local time zone skipped.
  return dateToDay(value) === day ? value : null
}

/** The `YYYY-MM-DD` day of a local date; empty without one. */
export function dateToDay(date: Date | null): string {
  if (!date) return ''
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** A typed `dd/mm/yyyy`, also without its zeros, as `YYYY-MM-DD`; nothing for what is no day. */
function typedDay(text: string): string | undefined {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
  if (!match) return undefined
  const [, date = '', month = '', year = ''] = match
  const day = `${year}-${month.padStart(2, '0')}-${date.padStart(2, '0')}`
  return dayToDate(day) ? day : undefined
}

/**
 * A calendar day as the server and the address write it (`YYYY-MM-DD`), chosen in NG-ZORRO's date picker and shown as
 * `dd/mm/yyyy` (DESIGN.md). The day can be typed, and is taken on Enter or when the field is left: the picker itself
 * drops a single keystroke, a day without its zeros, and the emptying of a clearable field.
 */
@Component({
  selector: 'vs-day-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzDatePickerModule],
  host: { '(input)': 'typed = true', '(keyup.enter)': 'commit($event)', '(focusout)': 'commit($event)' },
  template: `
    <nz-date-picker
      class="h-control w-44 tabular-nums"
      nzFormat="dd/MM/yyyy"
      nzPlaceHolder="Chọn ngày"
      [nzId]="controlId()"
      [nzAllowClear]="clearable()"
      [nzDisabled]="disabled()"
      [nzDisabledDate]="outside()"
      [nzStatus]="invalid() ? 'error' : ''"
      [ngModel]="date()"
      (ngModelChange)="pick($event)"
    />
  `,
})
export class DayPicker {
  /** The `id` of the text field, for its `<label for>`. */
  readonly controlId = input.required<string>()
  /** The chosen day (`YYYY-MM-DD`); empty for none. */
  readonly day = input.required<string>()
  /** The first and last days that can be chosen; empty for no limit. */
  readonly min = input('')
  readonly max = input('')
  readonly disabled = input(false)
  /** Whether the day can be emptied. */
  readonly clearable = input(false, { transform: booleanAttribute })
  readonly invalid = input(false)
  /** The `id` of the text that describes the field, such as its error. */
  readonly describedBy = input<string | null>(null)
  /** The newly chosen day; empty when cleared. */
  readonly dayChange = output<string>()

  protected readonly date = computed(() => dayToDate(this.day()))
  protected readonly outside = computed(() => {
    const min = this.min()
    const max = this.max()
    return (date: Date): boolean => {
      const day = dateToDay(date)
      return (!!min && day < min) || (!!max && day > max)
    }
  })

  /** Something was typed that the picker has not taken yet. */
  protected typed = false

  constructor() {
    describePickerField(this.invalid, this.describedBy)
  }

  protected pick(date: Date | null): void {
    this.typed = false
    const day = dateToDay(date)
    if (day !== this.day() && (day || this.clearable())) this.dayChange.emit(day)
  }

  protected commit(event: Event): void {
    const field = event.target
    if (!this.typed || !(field instanceof HTMLInputElement)) return
    this.typed = false
    const text = field.value.trim()
    const day = text && typedDay(text)
    if (day === undefined || day === this.day()) return
    const date = dayToDate(day)
    if (date ? !this.outside()(date) : this.clearable()) this.dayChange.emit(day)
  }
}

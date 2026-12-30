import { booleanAttribute, ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { NzDatePickerModule } from 'ng-zorro-antd/date-picker'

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

/**
 * A calendar day as the server and the address write it (`YYYY-MM-DD`), chosen in NG-ZORRO's date picker and shown as
 * `dd/mm/yyyy` (DESIGN.md). The day can be typed and confirmed with Enter; a clearable field emptied from the keyboard
 * is cleared, which the picker itself only does from its pointer-only clear icon.
 */
@Component({
  selector: 'vs-day-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzDatePickerModule],
  host: { '(keyup.enter)': 'clearIfEmptied($event)', '(focusout)': 'clearIfEmptied($event)' },
  template: `
    <nz-date-picker
      class="h-control w-44 tabular-nums"
      nzFormat="dd/MM/yyyy"
      nzPlaceHolder="Chọn ngày"
      [nzId]="controlId()"
      [nzAllowClear]="clearable()"
      [nzDisabled]="disabled()"
      [nzDisabledDate]="outside()"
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

  protected pick(date: Date | null): void {
    const day = dateToDay(date)
    if (day !== this.day() && (day || this.clearable())) this.dayChange.emit(day)
  }

  protected clearIfEmptied(event: Event): void {
    const field = event.target
    if (this.clearable() && this.day() && field instanceof HTMLInputElement && field.value.trim() === '') this.dayChange.emit('')
  }
}

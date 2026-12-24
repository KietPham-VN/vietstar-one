import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core'
import { DayPicker, dayToDate } from './day-picker'

/** The first and last days the server can turn into instants (`BusinessDate.First` and `Last`). */
const FIRST_DAY = '0001-01-02'
const LAST_DAY = '9999-12-30'

const usable = (day: string) => !day || (dayToDate(day) !== null && day >= FIRST_DAY && day <= LAST_DAY)

/** Why a period (`YYYY-MM-DD`, both days included) cannot be asked for; empty when it can. */
export function dayRangeProblem(from: string, to: string): string {
  if (!usable(from) || !usable(to)) return 'Ngày không hợp lệ. Hãy chọn lại ngày.'
  return from && to && from > to ? '“Từ ngày” phải trước hoặc trùng “Đến ngày”.' : ''
}

/** Two days that filter a list as one period; the fields stay together when the bar wraps and explain a wrong period. */
@Component({
  selector: 'vs-day-range',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPicker],
  template: `
    <div role="group" aria-label="Khoảng ngày">
      <div class="flex flex-wrap gap-3">
        <div class="space-y-1">
          <label [for]="controlId() + '-from'" class="block text-label-md text-muted">Từ ngày</label>
          <vs-day-picker [controlId]="controlId() + '-from'" clearable [day]="from()" (dayChange)="fromChange.emit($event)" />
        </div>
        <div class="space-y-1">
          <label [for]="controlId() + '-to'" class="block text-label-md text-muted">Đến ngày</label>
          <vs-day-picker [controlId]="controlId() + '-to'" clearable [day]="to()" (dayChange)="toChange.emit($event)" />
        </div>
      </div>
      @if (problem()) {
        <p role="alert" class="mt-1 text-body-sm text-error">{{ problem() }}</p>
      }
    </div>
  `,
})
export class DayRange {
  /** The fields are `<controlId>-from` and `<controlId>-to`. */
  readonly controlId = input.required<string>()
  readonly from = input.required<string>()
  readonly to = input.required<string>()
  readonly fromChange = output<string>()
  readonly toChange = output<string>()
  protected readonly problem = computed(() => dayRangeProblem(this.from(), this.to()))
}

import { afterNextRender, ChangeDetectionStrategy, Component, computed, ElementRef, inject, Injector, input, output } from '@angular/core'
import { LucidePlus, LucideX } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { type DayDraft, dayProblem, type IntervalDraft, MAX_INTERVALS } from '../../../core/catalog/business-hours'
import { parseTime } from '../../../core/format/time-of-day'
import { FormFieldFrame } from '../../../shared/ui/form-field'
import { Hint } from '../../../shared/ui/hint'
import { TimePicker } from '../../../shared/ui/time-picker'

/** One weekday of the opening hours: open or closed, its intervals, and the ways to copy it to other days. */
@Component({
  selector: 'vs-business-day-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucidePlus, LucideX, NzButtonModule, FormFieldFrame, Hint, TimePicker],
  host: {
    class: 'block py-bar',
    role: 'group',
    '[attr.aria-labelledby]': "fieldId() + '-name'",
    '(focusout)': 'leave($event)',
  },
  template: `
    <div class="flex flex-wrap items-start gap-x-4 gap-y-2">
      <div class="w-full md:w-40">
        <p class="mb-2 text-label-lg text-foreground" [id]="fieldId() + '-name'">{{ label() }}</p>
        <div
          class="flex h-9 items-center gap-4"
          role="radiogroup"
          [attr.aria-labelledby]="fieldId() + '-name'"
          [attr.aria-invalid]="undecided()"
          [attr.aria-describedby]="undecided() ? errorId() : null"
        >
          @for (choice of choices; track choice.open) {
            <label class="inline-flex h-9 cursor-pointer items-center gap-2 text-body-md text-foreground">
              <input
                type="radio"
                class="size-4 accent-primary"
                [name]="fieldId() + '-open'"
                [attr.aria-label]="choice.label + ', ' + label()"
                [checked]="day().open === choice.open"
                (change)="choose(choice.open)"
              />
              <span>{{ choice.label }}</span>
            </label>
          }
        </div>
      </div>
      <div class="min-w-0 flex-1 basis-full space-y-2 md:basis-0">
        @if (day().open) {
          @for (interval of day().intervals; track $index; let i = $index) {
            <div class="flex items-end gap-2" role="group" [attr.aria-label]="place(i)">
              <vs-form-field class="w-28" label="Giờ mở cửa" [context]="place(i)" [for]="timeId(i, 'opens')">
                <vs-time-picker
                  [controlId]="timeId(i, 'opens')"
                  [time]="interval.opensAt"
                  [invalid]="wrong(i)"
                  [describedBy]="wrong(i) ? errorId() : null"
                  (timeChange)="setTime(i, { opensAt: $event })"
                />
              </vs-form-field>
              <vs-form-field class="w-28" label="Giờ đóng cửa" [context]="place(i)" [for]="timeId(i, 'closes')">
                <vs-time-picker
                  [controlId]="timeId(i, 'closes')"
                  [time]="interval.closesAt"
                  [invalid]="wrong(i)"
                  [describedBy]="wrong(i) ? errorId() : null"
                  (timeChange)="setTime(i, { closesAt: $event })"
                />
              </vs-form-field>
              @if (day().intervals.length > 1) {
                <button nz-button nzType="text" type="button" vsHint [attr.aria-label]="'Bỏ ' + place(i)" (click)="remove(i)">
                  <svg lucideX class="size-4" aria-hidden="true"></svg>
                </button>
              }
            </div>
          }
          @if (day().intervals.length < maxIntervals) {
            <button nz-button nzSize="small" type="button" [id]="fieldId() + '-add'" (click)="add()">
              <svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm khoảng giờ<span class="sr-only">, {{ label() }}</span>
            </button>
          }
        }
      </div>
      @if (day().open !== null) {
        <div class="flex flex-wrap gap-actions md:w-40 md:flex-col md:items-stretch">
          <button nz-button nzSize="small" type="button" (click)="copyToWeek.emit()">
            Áp dụng cho cả tuần<span class="sr-only">, từ {{ label() }}</span>
          </button>
          <button nz-button nzSize="small" type="button" (click)="copyToDays.emit()">
            Sao chép sang…<span class="sr-only">, từ {{ label() }}</span>
          </button>
        </div>
      }
    </div>
    @if (problem(); as shown) {
      <p role="alert" class="mt-1 text-body-sm text-error" [id]="fieldId() + '-error'">{{ shown.message }}</p>
    }
  `,
})
export class BusinessDayRow {
  private readonly injector = inject(Injector)
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement

  /** The start of the ids in the row, unique on the page. */
  readonly fieldId = input.required<string>()
  readonly label = input.required<string>()
  readonly day = input.required<DayDraft>()
  /** Whether to say what is wrong: the user has left the day or tried to save. */
  readonly touched = input(false)
  /** A change to make to the day as it then is: `day` shows the one before it until the next rendering. */
  readonly dayChange = output<(day: DayDraft) => DayDraft>()
  /** Time to say what is wrong: the focus went somewhere else, or a field got a text that is no time. */
  readonly checked = output()
  readonly copyToWeek = output()
  readonly copyToDays = output()

  protected readonly maxIntervals = MAX_INTERVALS
  protected readonly choices = [
    { open: true, label: 'Mở cửa' },
    { open: false, label: 'Nghỉ' },
  ]
  protected readonly problem = computed(() => (this.touched() ? dayProblem(this.day()) : undefined))
  /** The mistake is the missing choice itself; any other is about times, whose fields name it. */
  protected readonly undecided = computed(() => !!this.problem() && this.day().open === null)
  protected readonly errorId = computed(() => (this.problem() ? `${this.fieldId()}-error` : null))

  protected place(index: number): string {
    return `khoảng ${index + 1}, ${this.label()}`
  }

  protected timeId(index: number, end: 'opens' | 'closes'): string {
    return `${this.fieldId()}-${end}-${index}`
  }

  protected wrong(index: number): boolean {
    return this.problem()?.intervals.includes(index) ?? false
  }

  protected leave(event: FocusEvent): void {
    if (!(event.relatedTarget instanceof Node && this.host.contains(event.relatedTarget))) this.checked.emit()
  }

  protected choose(open: boolean): void {
    this.dayChange.emit((day) => ({ ...day, open }))
  }

  protected setTime(index: number, change: Partial<IntervalDraft>): void {
    this.changeIntervals((intervals) => intervals.map((interval, i) => (i === index ? { ...interval, ...change } : interval)))
    // The picker empties a field it cannot read: the reason comes with it.
    if (Object.values(change).some((time) => time && !parseTime(time))) this.checked.emit()
  }

  protected add(): void {
    const index = this.day().intervals.length
    this.changeIntervals((intervals) => [...intervals, { opensAt: '', closesAt: '' }])
    this.focusLater(this.timeId(index, 'opens'))
  }

  protected remove(index: number): void {
    this.changeIntervals((intervals) => intervals.filter((_, i) => i !== index))
    this.focusLater(`${this.fieldId()}-add`)
  }

  private changeIntervals(change: (intervals: IntervalDraft[]) => IntervalDraft[]): void {
    this.dayChange.emit((day) => ({ ...day, intervals: change(day.intervals) }))
  }

  /** The button that was pressed may be gone, and with it the focus. */
  private focusLater(id: string): void {
    afterNextRender({ read: () => document.getElementById(id)?.focus() }, { injector: this.injector })
  }
}

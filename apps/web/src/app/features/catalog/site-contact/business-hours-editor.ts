import { afterNextRender, ChangeDetectionStrategy, Component, computed, inject, Injector, input, linkedSignal, signal } from '@angular/core'
import type { FieldTree } from '@angular/forms/signals'
import type { SiteContact } from '@vietstar/api-client/catalog'
import { NzButtonModule } from 'ng-zorro-antd/button'
import {
  BUSINESS_TIME_ZONE,
  copyDay,
  type DayDraft,
  dayProblem,
  dayText,
  emptyWeek,
  type HoursDraft,
  hoursOf,
  NO_HOURS,
  overwrittenDays,
  WEEK,
} from '../../../core/catalog/business-hours'
import { timeZoneLabel } from '../../../core/operations/receive-time'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { BusinessDayRow } from './business-day-row'
import { CopyDayDialog } from './copy-day-dialog'

/** A copy that waits for the user to accept what it overwrites. */
interface Copy {
  source: number
  targets: number[]
  overwritten: number[]
}

const names = (days: readonly number[]) => days.map((index) => WEEK[index]?.label ?? '').join(', ')

/**
 * The opening hours in the contact form: none, the free text from before the weekly schedule, or a week. Everything here
 * changes the form's draft only; the form's own save stores it.
 */
@Component({
  selector: 'vs-business-hours-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, BusinessDayRow, ConfirmDialog, CopyDayDialog],
  host: { class: 'block space-y-3', role: 'group', 'aria-labelledby': 'site-hours-title' },
  template: `
    <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h3 id="site-hours-title" class="text-label-lg text-foreground">Giờ làm việc</h3>
      <p class="text-body-sm text-muted">{{ timeZone }}</p>
    </div>
    @if (publishedText()) {
      <div class="rounded-sm border border-border bg-surface-subtle p-bar">
        <p class="text-label-md text-muted">Văn bản đang hiển thị trên website</p>
        <p class="mt-1 text-body-md break-words whitespace-pre-line text-foreground">{{ publishedText() }}</p>
      </div>
    }
    @if (hours().mode === 'week') {
      <div class="divide-y divide-border border-y border-border">
        @for (day of week; track day.weekday; let i = $index) {
          @if (field().days[i]; as dayField) {
            <vs-business-day-row
              [fieldId]="'site-hours-' + i"
              [label]="day.label"
              [day]="dayField().value()"
              [touched]="dayField().touched()"
              (dayChange)="setDay(i, $event)"
              (checked)="dayField().markAsTouched()"
              (copyToWeek)="copyToWeek(i)"
              (copyToDays)="chooseDays(i)"
            />
          }
        }
      </div>
    } @else if (hours().mode === 'none') {
      <p class="text-body-md text-muted">
        {{
          saved().mode !== 'none'
            ? 'Giờ làm việc sẽ không còn hiển thị trên website sau khi bạn lưu.'
            : 'Chưa thiết lập. Website không hiển thị giờ làm việc.'
        }}
      </p>
    }
    <p role="status" class="text-body-sm text-muted empty:hidden">{{ notice() }}</p>
    <div class="flex flex-wrap gap-actions">
      @if (hours().mode !== 'week') {
        <button nz-button type="button" id="site-hours-start" (click)="start()">
          {{ hours().mode === 'text' ? 'Thay bằng lịch theo tuần' : 'Thiết lập lịch theo tuần' }}
        </button>
      }
      @if (changed()) {
        <button nz-button type="button" id="site-hours-undo" (click)="undo()">
          {{ saved().mode === 'none' ? 'Bỏ lịch này' : 'Giữ giờ đang hiển thị' }}
        </button>
      }
      @if (hours().mode !== 'none' && saved().mode !== 'none') {
        <button nz-button nzDanger type="button" (click)="clearing.open(true)">Xóa giờ làm việc</button>
      }
    </div>

    <vs-copy-day-dialog
      [source]="copySource()"
      [hours]="textOf(copySource())"
      (closed)="copySource.set(null)"
      (copied)="copyChosen($event)"
    />
    <vs-confirm-dialog
      [open]="overwriting.isOpen()"
      title="Ghi đè giờ đã nhập?"
      [description]="overwriteText()"
      confirmLabel="Ghi đè"
      [destructive]="true"
      (confirm)="overwrite()"
      (closed)="overwriting.close()"
    />
    <vs-confirm-dialog
      [open]="clearing.isOpen()"
      title="Xóa giờ làm việc?"
      description="Website sẽ không hiển thị giờ làm việc sau khi bạn lưu. Trước khi lưu, bạn vẫn có thể giữ lại giờ đang hiển thị."
      confirmLabel="Xóa"
      [destructive]="true"
      (confirm)="clear()"
      (closed)="clearing.close()"
    />
  `,
})
export class BusinessHoursEditor {
  private readonly injector = inject(Injector)

  readonly field = input.required<FieldTree<HoursDraft>>()
  /** The contact details as they are saved: what the website shows now. */
  readonly contact = input.required<SiteContact>()

  protected readonly week = WEEK
  protected readonly timeZone = timeZoneLabel(BUSINESS_TIME_ZONE)
  protected readonly hours = computed(() => this.field()().value())
  protected readonly saved = computed(() => hoursOf(this.contact()))
  protected readonly publishedText = computed(() => this.saved().text)
  /** The draft would change what is saved, which one button takes back. */
  protected readonly changed = computed(() => {
    const [hours, saved] = [this.hours(), this.saved()]
    return hours.mode !== saved.mode || hours.days.some((day, index) => dayText(day) !== dayText(saved.days[index] ?? day))
  })
  /** What the last copy did; a save makes it old news. */
  protected readonly notice = linkedSignal({ source: this.contact, computation: () => '' })
  protected readonly copySource = signal<number | null>(null)
  protected readonly overwriting = new ConfirmTarget<Copy>()
  protected readonly clearing = new ConfirmTarget<true>()
  protected readonly overwriteText = computed(() => {
    const copy = this.overwriting.target()
    if (!copy) return ''
    const lost = copy.overwritten.map((index) => `${names([index])} (${this.textOf(index) || 'chưa hợp lệ'})`).join('; ')
    return `Giờ của ${names([copy.source])} (${this.textOf(copy.source)}) sẽ thay cho: ${lost}.`
  })

  protected start(): void {
    this.set({ ...this.hours(), mode: 'week', days: emptyWeek() })
    this.focusLater('[name="site-hours-0-open"]')
  }

  protected undo(): void {
    this.set(this.saved())
    this.focusLater('#site-hours-start, [name="site-hours-0-open"]')
  }

  protected clear(): void {
    this.clearing.close()
    this.set(NO_HOURS)
    this.focusLater('#site-hours-undo')
  }

  protected setDay(index: number, change: (day: DayDraft) => DayDraft): void {
    this.setDays([index], change)
    this.notice.set('')
  }

  protected copyToWeek(source: number): void {
    if (this.ready(source))
      this.copy(
        source,
        [...WEEK.keys()].filter((index) => index !== source),
      )
  }

  protected chooseDays(source: number): void {
    if (this.ready(source)) this.copySource.set(source)
  }

  protected copyChosen(targets: number[]): void {
    const source = this.copySource()
    this.copySource.set(null)
    // Once the dialog has closed: a question that opens before would give the focus back to a button that is gone.
    if (source !== null)
      afterNextRender(
        {
          read: () => {
            this.copy(source, targets)
          },
        },
        { injector: this.injector },
      )
  }

  protected overwrite(): void {
    const copy = this.overwriting.target()
    this.overwriting.close()
    if (copy) this.write(copy.source, copy.targets)
  }

  protected textOf(index: number | null): string {
    const day = index === null ? undefined : this.hours().days[index]
    return day && !dayProblem(day) ? dayText(day) : ''
  }

  /** Only a day without mistakes is copied; otherwise its mistake is shown. */
  private ready(source: number): boolean {
    this.field().days[source]?.().markAsTouched()
    const day = this.hours().days[source]
    return !!day && !dayProblem(day)
  }

  private copy(source: number, targets: number[]): void {
    const { days } = this.hours()
    const day = days[source]
    if (!day) return
    const overwritten = overwrittenDays(days, day, targets)
    if (overwritten.length > 0) this.overwriting.open({ source, targets, overwritten })
    else this.write(source, targets)
  }

  private write(source: number, targets: number[]): void {
    const day = this.hours().days[source]
    if (!day) return
    // A day that is closed already keeps the times it shows again when it opens.
    this.setDays(targets, (target) => (target.open === false && !day.open ? target : day))
    this.notice.set(`Đã sao chép giờ của ${names([source])} sang ${names(targets)}. Bấm “Lưu” để cập nhật website.`)
  }

  /** Each day gets values of its own; the rest of the object is what the form knows the day by, so it stays. */
  private setDays(indexes: readonly number[], change: (day: DayDraft) => DayDraft): void {
    const hours = this.hours()
    this.set({ ...hours, days: hours.days.map((day, index) => (indexes.includes(index) ? { ...day, ...copyDay(change(day)) } : day)) })
  }

  private set(hours: HoursDraft): void {
    this.field()().value.set(hours)
  }

  /** The pressed button is gone after the change, and with it the focus. */
  private focusLater(selector: string): void {
    afterNextRender({ read: () => document.querySelector<HTMLElement>(selector)?.focus() }, { injector: this.injector })
  }
}

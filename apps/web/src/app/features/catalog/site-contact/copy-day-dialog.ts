import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal } from '@angular/core'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzCheckboxModule } from 'ng-zorro-antd/checkbox'
import { WEEK } from '../../../core/catalog/business-hours'
import { Dialog } from '../../../shared/ui/dialog'

/** The days to copy one day's hours to. */
@Component({
  selector: 'vs-copy-day-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, NzCheckboxModule, Dialog],
  template: `
    <vs-dialog #dialog [open]="source() !== null" [title]="title()" [description]="hours()" (closed)="closed.emit()">
      <fieldset [attr.aria-describedby]="missing() ? 'copy-day-error' : null">
        <legend class="mb-1 text-label-lg text-foreground">Sao chép sang</legend>
        <div class="grid grid-cols-2 gap-x-4">
          @for (day of targets(); track day.index) {
            <label
              nz-checkbox
              class="h-9 items-center"
              [nzChecked]="chosen().includes(day.index)"
              (nzCheckedChange)="toggle(day.index, $event)"
              >{{ day.label }}</label
            >
          }
        </div>
        @if (missing()) {
          <p id="copy-day-error" role="alert" class="mt-1 text-body-sm text-error">Chọn ít nhất một ngày.</p>
        }
      </fieldset>
      <ng-container vsDialogActions>
        <button nz-button type="button" (click)="dialog.close()">Hủy</button>
        <button nz-button nzType="primary" type="button" (click)="copy()">Sao chép</button>
      </ng-container>
    </vs-dialog>
  `,
})
export class CopyDayDialog {
  /** The position in `WEEK` of the day to copy; `null` closes the dialog. */
  readonly source = input.required<number | null>()
  /** The hours that are copied, in one line. */
  readonly hours = input.required<string>()
  readonly closed = output()
  /** The positions of the chosen days, in the order of the week. */
  readonly copied = output<number[]>()

  protected readonly title = computed(() => `Sao chép giờ của ${WEEK[this.source() ?? 0]?.label ?? ''}`)
  protected readonly targets = computed(() =>
    WEEK.map(({ label }, index) => ({ index, label })).filter(({ index }) => index !== this.source()),
  )
  protected readonly chosen = signal<number[]>([])
  protected readonly missing = signal(false)

  constructor() {
    effect(() => {
      this.source()
      this.chosen.set([])
      this.missing.set(false)
    })
  }

  protected toggle(index: number, checked: boolean): void {
    this.chosen.update((chosen) => (checked ? [...chosen, index].sort((a, b) => a - b) : chosen.filter((other) => other !== index)))
    this.missing.set(false)
  }

  protected copy(): void {
    if (this.chosen().length === 0) this.missing.set(true)
    else this.copied.emit(this.chosen())
  }
}

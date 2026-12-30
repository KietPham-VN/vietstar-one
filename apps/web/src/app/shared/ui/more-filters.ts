import { ChangeDetectionStrategy, Component, input, linkedSignal } from '@angular/core'
import { LucideListFilter } from '@lucide/angular'
import { NzButtonModule } from 'ng-zorro-antd/button'

/**
 * The filters of a list beside its search: `<vs-more-filters [count]="2">…fields…</vs-more-filters>` in the flex row or
 * grid of the filter bar. Below 640 px they wait behind a "Bộ lọc" button that says how many are in use, so the first
 * record is on the first screen; from there on the fields lie in the bar as if this element were not there. They stay
 * in the page while hidden, so nothing chosen or typed is lost.
 */
@Component({
  selector: 'vs-more-filters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideListFilter, NzButtonModule],
  host: { class: 'contents' },
  template: `
    <button
      nz-button
      type="button"
      class="justify-self-start sm:hidden"
      [attr.aria-expanded]="open()"
      [attr.aria-controls]="fieldsId"
      (click)="open.set(!open())"
    >
      <svg lucideListFilter class="size-4" aria-hidden="true"></svg>
      <span
        >Bộ lọc
        @if (count() > 0) {
          ({{ count() }}<span class="sr-only"> đang dùng</span>)
        }
      </span>
    </button>
    <div [id]="fieldsId" class="w-full gap-3 sm:contents" [class]="open() ? 'grid' : 'max-sm:hidden'"><ng-content /></div>
  `,
})
export class MoreFilters {
  /** How many of these filters are in use. */
  readonly count = input.required<number>()
  /** One of them has to be corrected: they open, so that what is wrong is seen. */
  readonly attention = input(false)
  protected readonly fieldsId = `vs-filters-${Math.random().toString(36).slice(2, 8)}`
  protected readonly open = linkedSignal<boolean, boolean>({
    source: this.attention,
    computation: (attention, previous) => attention || (previous?.value ?? false),
  })
}

import { ChangeDetectionStrategy, Component, input } from '@angular/core'
import { type PlaceholderColumn, TablePlaceholder } from '../../../shared/ui/table-placeholder'

/**
 * The columns of the table, with the lines of a lead in each (see lead-row.ts). The widths are fixed, so the columns
 * stay where they are when the leads arrive: each holds its controls on one line at 1280 px and the notes take the rest.
 */
export const LEAD_COLUMNS: readonly PlaceholderColumn[] = [
  { title: 'Gửi lúc', lines: ['h-5 w-28', 'h-4 w-20'], width: 'w-36' },
  { title: 'Khách', lines: ['h-4.5 w-24'], width: 'w-30' },
  { title: 'Số điện thoại', lines: ['h-11 w-26'], width: 'w-41' },
  { title: 'Nhu cầu', lines: ['h-5 w-full'] },
  { title: 'Zalo', lines: ['h-11 w-38'], width: 'w-41' },
  { title: 'Liên hệ', lines: ['h-11 w-24'], width: 'w-32' },
  { title: 'Thông tin thêm', lines: ['h-11 w-16'], width: 'w-36' },
]

/** The leads before they are there: the table, or the stacked cards when the page stacks them. */
@Component({
  selector: 'vs-leads-loading',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TablePlaceholder],
  host: { class: 'block overflow-hidden rounded-md border border-border bg-surface' },
  template: `
    @if (narrow()) {
      @for (card of cards; track card) {
        <div class="space-y-2 border-b border-border p-4 last:border-b-0" data-placeholder="lead">
          <div>
            <div class="flex h-4.5 items-center"><div class="vs-skeleton h-3 w-32"></div></div>
            <div class="flex h-11 items-center"><div class="vs-skeleton h-3 w-26"></div></div>
          </div>
          <div class="flex h-5 items-center"><div class="vs-skeleton h-3 w-52"></div></div>
          <div class="flex flex-wrap gap-x-4 gap-y-2">
            <div class="flex h-11 w-38 items-center"><div class="vs-skeleton h-3 w-full"></div></div>
            <div class="flex h-11 w-24 items-center"><div class="vs-skeleton h-3 w-full"></div></div>
          </div>
          <div class="flex h-4 items-center"><div class="vs-skeleton h-3 w-56"></div></div>
          <div class="flex h-11 items-center"><div class="vs-skeleton h-3 w-16"></div></div>
        </div>
      }
    } @else {
      <vs-table-placeholder [columns]="columns" />
    }
  `,
})
export class LeadsLoading {
  /** Whether the page stacks the leads: decided once, by the page, for these and for the leads. */
  readonly narrow = input.required<boolean>()
  protected readonly columns = LEAD_COLUMNS
  protected readonly cards = [1, 2, 3]
}

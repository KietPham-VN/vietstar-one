import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import type { DailyFigures } from '@vietstar/api-client/operations/reports'
import { formatVnd } from '../../../core/operations/values'

export interface FlowBar {
  key: string
  label: string
  hint: string
  /** Not there while the figures load. */
  amount?: bigint
  /** The bar's length as a percentage of the largest amount, to one decimal; 0 draws nothing. */
  percent: number
}

const ROWS = [
  { key: 'booked', label: 'Giá trị đơn đã tạo', hint: 'Tổng các đơn tạo trong ngày' },
  { key: 'served', label: 'Doanh thu bán hàng', hint: 'Món đã giao khách' },
  { key: 'collected', label: 'Tiền thu', hint: 'Tiền mặt đã thu' },
] as const

/**
 * The day's three money totals on one VND scale: what was ordered, what was served and what was collected. The
 * amounts are the server's; only the bar lengths are worked out here, in bigint so no amount passes through a number.
 */
export function flowBars(figures: DailyFigures): FlowBar[] {
  const amounts = { booked: figures.bookedValueVnd, served: figures.grossSalesVnd, collected: figures.cashCollectionsVnd }
  const rows = ROWS.map((row) => ({ ...row, amount: amounts[row.key] }))
  const max = rows.reduce((top, row) => (row.amount > top ? row.amount : top), 0n)
  return rows.map((row) => ({ ...row, percent: max > 0n && row.amount > 0n ? Number((row.amount * 1000n) / max) / 10 : 0 }))
}

/**
 * A horizontal bar per total, one hue, sharing a zero baseline on the left. Each bar's value is printed beside it,
 * so the list reads as a table to a screen reader and the bars themselves are hidden from it. Without figures yet the
 * amounts are placeholders and no bar is drawn.
 */
@Component({
  selector: 'vs-figure-flow',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <ul class="space-y-4 p-4" aria-label="Đặt, giao và thu trong ngày (VND)">
      @for (bar of bars(); track bar.key) {
        <li
          class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 sm:grid-cols-[11rem_minmax(0,1fr)_7rem]"
          [attr.data-flow]="bar.key"
        >
          <div class="min-w-0">
            <span class="block text-label-lg text-foreground">{{ bar.label }}</span>
            <span class="block text-body-sm text-muted">{{ bar.hint }}</span>
          </div>
          <div class="col-span-2 row-start-2 h-3 border-l border-border-strong sm:col-span-1 sm:row-start-auto" aria-hidden="true">
            @if (bar.percent > 0) {
              <div class="h-full min-w-0.5 rounded-r-xs bg-primary" [style.width.%]="bar.percent"></div>
            }
          </div>
          @if (bar.amount !== undefined) {
            <span class="text-right text-label-lg text-foreground tabular-nums">{{ vnd(bar.amount) }}</span>
          } @else {
            <span class="vs-skeleton ml-auto block h-3 w-20"></span>
          }
        </li>
      }
    </ul>
    @if (empty()) {
      <p class="m-0 px-4 pb-4 text-body-sm text-muted">Chưa có đơn, món giao hay lần thu tiền nào trong ngày.</p>
    }
  `,
})
export class FigureFlow {
  readonly figures = input.required<DailyFigures | undefined>()
  protected readonly vnd = formatVnd
  protected readonly bars = computed((): FlowBar[] => {
    const figures = this.figures()
    return figures ? flowBars(figures) : ROWS.map((row) => ({ ...row, percent: 0 }))
  })
  /** Judged by the transactions, not the totals: an order of zero-priced items is still an order. */
  protected readonly empty = computed(() => {
    const f = this.figures()
    if (!f) return false
    return f.bookings.length === 0 && f.servedLines.length === 0 && f.collections.length === 0
  })
}

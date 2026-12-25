import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import type { DailyFigures } from '@vietstar/api-client/operations/reports'
import { NzTableModule } from 'ng-zorro-antd/table'
import { lineStatusLabel, orderNumber } from '../../../core/operations/status'
import { branchDateTime } from '../../../core/operations/shift-time'
import { formatVnd } from '../../../core/operations/values'

/** Which transactions of the figures a table lists. */
export type FigureKind = 'bookings' | 'served' | 'collections' | 'prepaid' | 'unpaid' | 'drawer'

interface Row {
  key: string
  at?: Timestamp
  order: string
  text: string
  amount: bigint
}

/** The rows a total adds up, in the order the server returned them; orders are numbered as on the POS (`Q1-0042`). */
export function figureRows(figures: DailyFigures, kind: FigureKind, branchCode: string): Row[] {
  const order = (n: bigint) => orderNumber(branchCode, n)
  const line = (l: DailyFigures['servedLines'][number]): Row => {
    const variant = l.variantName ? ` · ${l.variantName}` : ''
    return {
      key: l.lineId,
      order: order(l.orderNumber),
      text: `${l.quantity} × ${l.itemName}${variant} (${lineStatusLabel(l.status)})`,
      amount: l.amountVnd,
    }
  }
  switch (kind) {
    case 'bookings':
      return figures.bookings.map((b) => ({
        key: b.orderId,
        at: b.createdAt,
        order: order(b.number),
        text: `Vé ${b.ticket}`,
        amount: b.totalVnd,
      }))
    case 'served':
      return figures.servedLines.map(line)
    case 'prepaid':
      return figures.prepaidOpenLines.map(line)
    case 'unpaid':
      return figures.unpaidServedLines.map(line)
    case 'collections':
      return figures.collections.map((c) => ({
        key: c.paymentId,
        at: c.succeededAt,
        order: order(c.orderNumber),
        text: c.method === 'cash' ? 'Tiền mặt' : c.method,
        amount: c.amountVnd,
      }))
    case 'drawer':
      return figures.drawerEntries.map((e) => ({
        key: e.entryId,
        at: e.recordedAt,
        order: '',
        text: e.type === 'opening' ? 'Tiền đầu ca' : 'Bán hàng tiền mặt',
        amount: e.amountVnd,
      }))
  }
}

/** A total's transactions as a table; the page shows one at a time, in tabs named after the total. */
@Component({
  selector: 'vs-figure-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule],
  host: { class: 'block' },
  template: `
    <div [attr.data-figure-lines]="kind()">
      @if (rows().length > 0) {
        <!-- Nothing in the table takes the focus, so the region that scrolls it does. -->
        <div class="overflow-x-auto" role="region" tabindex="0" [attr.aria-label]="label()">
          <nz-table #table class="block min-w-110" [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" nzSize="small">
            <caption class="sr-only">
              {{ label() }}
            </caption>
            <thead>
              <tr>
                @if (timed()) {
                  <th nzWidth="150px">Thời điểm</th>
                }
                <th>Đơn</th>
                <th>Nội dung</th>
                <th class="text-right">Số tiền (VND)</th>
              </tr>
            </thead>
            <tbody>
              @for (row of table.data; track row.key) {
                <tr>
                  @if (timed()) {
                    <td class="whitespace-nowrap tabular-nums">{{ row.at ? time(row.at, timeZone()) : '—' }}</td>
                  }
                  <td class="tabular-nums">{{ row.order }}</td>
                  <td>{{ row.text }}</td>
                  <td class="text-right tabular-nums">{{ vnd(row.amount) }}</td>
                </tr>
              }
            </tbody>
          </nz-table>
        </div>
      } @else {
        <p class="m-0 px-4 py-6 text-center text-body-md text-muted">Không có giao dịch.</p>
      }
    </div>
  `,
})
export class FigureTable {
  readonly kind = input.required<FigureKind>()
  readonly label = input.required<string>()
  readonly figures = input.required<DailyFigures>()
  readonly branchCode = input.required<string>()
  /** The branch's: a transaction's day is the branch's day, wherever the browser is. */
  readonly timeZone = input.required<string>()
  protected readonly time = branchDateTime
  protected readonly vnd = formatVnd
  protected readonly rows = computed(() => figureRows(this.figures(), this.kind(), this.branchCode()))
  /** Order lines carry no time of their own in the figures; their tables leave the column out. */
  protected readonly timed = computed(() => this.rows().some((row) => row.at !== undefined))
}

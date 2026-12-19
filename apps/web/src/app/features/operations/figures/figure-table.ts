import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import type { Timestamp } from '@bufbuild/protobuf/wkt'
import type { DailyFigures } from '@vietstar/api-client/operations/reports'
import { NzTableModule } from 'ng-zorro-antd/table'
import { lineStatusLabel, orderNumber } from '../../../core/operations/status'
import { formatVnd } from '../../../core/operations/values'
import { DateTime } from '../../../shared/ui/form-field'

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

/** A total's transactions, folded under a native disclosure (keyboard-operable without script). */
@Component({
  selector: 'vs-figure-table',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzTableModule, DateTime],
  host: { class: 'block border-t border-border' },
  template: `
    <details [attr.data-figure-lines]="kind()">
      <summary class="cursor-pointer px-4 py-3 text-label-lg text-foreground">{{ label() }} ({{ rows().length }})</summary>
      @if (rows().length > 0) {
        <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" nzSize="small">
          <caption class="sr-only">
            {{ label() }}
          </caption>
          <thead>
            <tr>
              @if (timed()) {
                <th>Thời điểm</th>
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
                  <td><vs-date-time [value]="row.at" /></td>
                }
                <td class="tabular-nums">{{ row.order }}</td>
                <td>{{ row.text }}</td>
                <td class="text-right tabular-nums">{{ vnd(row.amount) }}</td>
              </tr>
            }
          </tbody>
        </nz-table>
      } @else {
        <p class="px-4 pb-3 text-body-sm text-muted">Không có giao dịch.</p>
      }
    </details>
  `,
})
export class FigureTable {
  readonly kind = input.required<FigureKind>()
  readonly label = input.required<string>()
  readonly figures = input.required<DailyFigures>()
  readonly branchCode = input.required<string>()
  protected readonly vnd = formatVnd
  protected readonly rows = computed(() => figureRows(this.figures(), this.kind(), this.branchCode()))
  /** Order lines carry no time of their own in the figures; their tables leave the column out. */
  protected readonly timed = computed(() => this.rows().some((row) => row.at !== undefined))
}

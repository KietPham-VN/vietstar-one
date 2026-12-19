import { ChangeDetectionStrategy, Component, input, output } from '@angular/core'
import { OrderService } from '@vietstar/api-client/operations/orders'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { formatVnd } from '../../../core/operations/values'
import { lineStatusLabel, orderNumber, paymentStatusLabel } from '../../../core/operations/status'
import { injectQuery } from '../../../core/query/query'
import { Dialog } from '../../../shared/ui/dialog'
import { QueryState } from '../../../shared/ui/query-state'

/** What a consumption movement was deducted for: its order (GetOrder) with the line marked (AC-US-POS-022-05). */
@Component({
  selector: 'vs-movement-source',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NzButtonModule, Dialog, QueryState],
  template: `
    <vs-dialog #dialog [open]="!!orderId()" title="Nguồn trừ kho" description="Đơn hàng và món đã làm trừ kho." (closed)="closed.emit()">
      <vs-query-state [query]="order" [compact]="true">
        <ng-template>
          @if (order.data()?.order; as o) {
            <p class="text-body-md text-foreground">
              Đơn <span class="font-mono">{{ number(o.number) }}</span> · Vé {{ o.ticket }} · {{ payment(o.paymentStatus) }}
            </p>
            <ul class="mt-3 divide-y divide-border rounded-md border border-border" aria-label="Các món trong đơn">
              @for (line of o.lines; track line.id) {
                <li class="flex items-start justify-between gap-3 px-3 py-2" [class.bg-primary-container]="line.id === lineId()">
                  <span class="text-body-md">
                    {{ line.quantity }} × {{ line.itemName }}{{ line.variantName ? ' · ' + line.variantName : '' }}
                    <span class="block text-body-sm text-muted">
                      {{ status(line.status) }}{{ line.id === lineId() ? ' · Món đã trừ kho' : '' }}
                    </span>
                  </span>
                  <span class="tabular-nums">{{ vnd(line.amountVnd) }}</span>
                </li>
              }
            </ul>
          }
        </ng-template>
      </vs-query-state>
      <button vsDialogActions nz-button type="button" (click)="dialog.close()">Đóng</button>
    </vs-dialog>
  `,
})
export class MovementSource {
  readonly branchCode = input.required<string>()
  /** The order to show; none closes the dialog. */
  readonly orderId = input<string>()
  readonly lineId = input<string>()
  readonly closed = output()

  protected readonly vnd = formatVnd
  protected readonly status = lineStatusLabel
  protected readonly payment = paymentStatusLabel
  protected readonly number = (n: bigint) => orderNumber(this.branchCode(), n)
  protected readonly order = injectQuery(() => {
    const orderId = this.orderId()
    return orderId ? { method: OrderService.method.getOrder, input: { orderId } } : null
  })
}

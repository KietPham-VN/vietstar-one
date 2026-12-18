import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { InventoryService, type StockBalance, type StockMovement, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { enteredUnitLabel, formatMilli, formatQuantity, formatUnitCost, baseUnitLabel } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/query'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'

const TYPES = [
  { value: StockMovementType.UNSPECIFIED, label: 'Tất cả' },
  { value: StockMovementType.RECEIPT, label: 'Nhập kho' },
  { value: StockMovementType.SALE_CONSUMPTION, label: 'Pha chế' },
] as const

/** What a movement entered: `1,25 kg · 250 ₫/g` on a receipt, the order line it was deducted for otherwise. */
export function movementDetail(movement: StockMovement, unit: BaseUnit): string {
  if (movement.type === StockMovementType.RECEIPT) {
    const entered = movement.enteredQuantity
      ? `${formatMilli(movement.enteredQuantity.milli)} ${enteredUnitLabel(movement.enteredUnit)}`
      : ''
    const cost = movement.unitCost ? `${formatUnitCost(movement.unitCost.microVnd)} ₫/${baseUnitLabel(unit)}` : ''
    return [entered, cost, movement.reference].filter(Boolean).join(' · ')
  }
  return 'Pha chế món của đơn hàng'
}

/**
 * The stock movements of one ingredient at a branch (ListStockMovements), newest first, filtered on the server, with
 * the cursor footer: the movements behind a balance (AC-US-POS-022).
 */
@Component({
  selector: 'vs-stock-movements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzTableModule, NzTagModule, CursorFooter, DateTime, QueryState, EmptyState],
  template: `
    <div
      class="mb-3 flex flex-wrap items-center gap-3 rounded-md border border-border bg-surface p-2"
      role="group"
      aria-label="Lọc lịch sử kho"
    >
      <label for="movement-ingredient" class="text-label-md text-muted">Nguyên liệu</label>
      <select
        id="movement-ingredient"
        class="vs-native-select w-56"
        [ngModel]="ingredientId()"
        (ngModelChange)="ingredientChange.emit($event)"
      >
        @for (balance of balances(); track balance.ingredientId) {
          <option [value]="balance.ingredientId">{{ balance.ingredientName }}</option>
        }
      </select>
      <label for="movement-type" class="text-label-md text-muted">Loại</label>
      <select id="movement-type" class="vs-native-select w-40" [ngModel]="type()" (ngModelChange)="type.set(+$event)">
        @for (t of types; track t.value) {
          <option [value]="t.value">{{ t.label }}</option>
        }
      </select>
    </div>
    <vs-query-state [query]="pages" [skeleton]="{ columns: 5 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Lịch sử kho
            </caption>
            <thead>
              <tr>
                <th>Thời điểm</th>
                <th>Loại</th>
                <th class="text-right">Số lượng</th>
                <th class="text-right">Tồn sau</th>
                <th>Chi tiết</th>
              </tr>
            </thead>
            <tbody>
              @for (row of table.data; track row.movement.id) {
                <tr>
                  <td><vs-date-time [value]="row.movement.occurredAt" /></td>
                  <td>
                    <nz-tag [nzColor]="row.receipt ? 'success' : 'processing'">{{ row.receipt ? 'Nhập kho' : 'Pha chế' }}</nz-tag>
                  </td>
                  <td class="text-right tabular-nums">{{ row.quantity }}</td>
                  <td class="text-right tabular-nums">{{ row.balance }}</td>
                  <td class="text-body-sm text-muted">{{ row.detail }}</td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Chưa có biến động kho" /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class StockMovements {
  readonly branchId = input.required<string>()
  readonly balances = input.required<readonly StockBalance[]>()
  readonly ingredientId = input.required<string>()
  readonly ingredientChange = output<string>()
  protected readonly types = TYPES
  protected readonly type = signal<StockMovementType>(StockMovementType.UNSPECIFIED)
  protected readonly pageSize = signal(25)

  protected readonly pages = injectCursorPages(() => ({
    method: InventoryService.method.listStockMovements,
    input: (pageToken) => ({
      branchId: this.branchId(),
      ingredientId: this.ingredientId(),
      type: this.type(),
      pageSize: this.pageSize(),
      pageToken,
    }),
    nextPageToken: (page) => page.nextPageToken,
  }))

  private readonly byIngredient = computed(() => new Map(this.balances().map((balance) => [balance.ingredientId, balance])))
  protected readonly rows = computed(() =>
    (this.pages.page()?.movements ?? []).map((movement) => {
      const balance = this.byIngredient().get(movement.ingredientId)
      const unit = balance?.baseUnit ?? BaseUnit.UNSPECIFIED
      const quantity = movement.quantity?.milli ?? 0n
      return {
        movement,
        receipt: movement.type === StockMovementType.RECEIPT,
        quantity: `${quantity > 0n ? '+' : ''}${formatQuantity(quantity, unit)}`,
        balance: formatQuantity(movement.balanceAfter?.milli ?? 0n, unit),
        detail: movementDetail(movement, unit),
      }
    }),
  )
}

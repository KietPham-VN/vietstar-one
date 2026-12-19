import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core'
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { FormsModule } from '@angular/forms'
import { InventoryService, type StockBalance, type StockMovement, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { enteredUnitLabel, formatMilli, formatQuantity, formatUnitCost, baseUnitLabel } from '../../../core/operations/values'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages, injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { MovementSource } from './movement-source'

const dateTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })

const TYPES = [
  { value: StockMovementType.UNSPECIFIED, label: 'Tất cả' },
  { value: StockMovementType.RECEIPT, label: 'Nhập kho' },
  { value: StockMovementType.SALE_CONSUMPTION, label: 'Pha chế' },
] as const

/**
 * What a movement entered: `1,25 kg · 250 ₫/g` on a receipt, `3 Hộp × 50 g · …` on a receipt in a pack unit (named by
 * `packName`, with the factor the receipt kept), the order line it was deducted for otherwise.
 */
export function movementDetail(movement: StockMovement, unit: BaseUnit, packName = 'gói'): string {
  if (movement.type === StockMovementType.RECEIPT) {
    const quantity = movement.enteredQuantity ? formatMilli(movement.enteredQuantity.milli) : ''
    const packed = movement.packUnitId ? `${packName} × ${formatQuantity(movement.packFactor?.milli, unit)}` : ''
    const entered = quantity && `${quantity} ${packed || enteredUnitLabel(movement.enteredUnit)}`
    const cost = movement.unitCost ? `${formatUnitCost(movement.unitCost.microVnd)} ₫/${baseUnitLabel(unit)}` : ''
    return [entered, cost, movement.reference].filter(Boolean).join(' · ')
  }
  return 'Pha chế món của đơn hàng'
}

/** The server's half-open period for the chosen days (`yyyy-mm-dd`, local): from the first day's start to after the last. */
export function periodBounds(fromDay: string, toDay: string): { from?: Date; to?: Date } {
  const from = fromDay ? new Date(`${fromDay}T00:00`) : undefined
  const to = toDay ? new Date(`${toDay}T00:00`) : undefined
  to?.setDate(to.getDate() + 1)
  return {
    from: from && !Number.isNaN(from.getTime()) ? from : undefined,
    to: to && !Number.isNaN(to.getTime()) ? to : undefined,
  }
}

/**
 * The stock movements of one ingredient at a branch (ListStockMovements), newest first, filtered on the server, with
 * the cursor footer: the movements behind a balance (AC-US-POS-022).
 */
@Component({
  selector: 'vs-stock-movements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    CursorFooter,
    DateTime,
    QueryState,
    EmptyState,
    MovementSource,
  ],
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
      <!-- Each label stays with its field when the bar wraps. -->
      <span class="flex items-center gap-2">
        <label for="movement-from" class="text-label-md text-muted">Từ ngày</label>
        <input
          nz-input
          id="movement-from"
          type="date"
          class="w-44"
          [max]="toDay()"
          [ngModel]="fromDay()"
          (ngModelChange)="fromDay.set($event)"
        />
      </span>
      <span class="flex items-center gap-2">
        <label for="movement-to" class="text-label-md text-muted">Đến ngày</label>
        <input
          nz-input
          id="movement-to"
          type="date"
          class="w-44"
          [min]="fromDay()"
          [ngModel]="toDay()"
          (ngModelChange)="toDay.set($event)"
        />
      </span>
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
                  <td class="text-body-sm text-muted">
                    {{ row.detail }}
                    @if (!row.receipt && canReadOrders() && row.movement.sourceId) {
                      <button
                        nz-button
                        nzType="link"
                        nzSize="small"
                        type="button"
                        [attr.aria-label]="'Xem đơn hàng đã trừ kho lúc ' + row.at"
                        (click)="source.set(row.movement)"
                      >
                        Xem đơn
                      </button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </nz-table>
          <ng-template #empty><vs-empty-state title="Chưa có biến động kho" /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>
    <vs-movement-source
      [branchCode]="branchCode()"
      [orderId]="source()?.sourceId"
      [lineId]="source()?.sourceLineId"
      (closed)="source.set(undefined)"
    />
  `,
})
export class StockMovements {
  private readonly currentUser = inject(CurrentUser)
  readonly branchId = input.required<string>()
  readonly branchCode = input.required<string>()
  readonly balances = input.required<readonly StockBalance[]>()
  readonly ingredientId = input.required<string>()
  readonly ingredientChange = output<string>()
  protected readonly types = TYPES
  protected readonly type = signal<StockMovementType>(StockMovementType.UNSPECIFIED)
  protected readonly pageSize = signal(25)
  protected readonly fromDay = signal('')
  protected readonly toDay = signal('')
  protected readonly canReadOrders = computed(() => this.currentUser.canAt(P.ordersRead, this.branchId()))
  /** The consumption whose order is shown. */
  protected readonly source = signal<StockMovement | undefined>(undefined)

  protected readonly pages = injectCursorPages(() => ({
    method: InventoryService.method.listStockMovements,
    input: (pageToken) => {
      const period = periodBounds(this.fromDay(), this.toDay())
      return {
        branchId: this.branchId(),
        ingredientId: this.ingredientId(),
        type: this.type(),
        from: period.from && timestampFromDate(period.from),
        to: period.to && timestampFromDate(period.to),
        pageSize: this.pageSize(),
        pageToken,
      }
    },
    nextPageToken: (page) => page.nextPageToken,
  }))

  private readonly byIngredient = computed(() => new Map(this.balances().map((balance) => [balance.ingredientId, balance])))
  /** Pack unit names, for receipts entered in one; the list needs `operations.ingredients.read`. */
  private readonly ingredientList = injectQuery(() =>
    this.currentUser.can(P.ingredientsRead) ? { method: InventoryService.method.listIngredients, input: {} } : null,
  )
  private readonly packNames = computed(
    () =>
      new Map(
        (this.ingredientList.data()?.ingredients ?? []).flatMap((ingredient) => ingredient.packUnits.map((pack) => [pack.id, pack.name])),
      ),
  )
  protected readonly rows = computed(() =>
    (this.pages.page()?.movements ?? []).map((movement) => {
      const balance = this.byIngredient().get(movement.ingredientId)
      const unit = balance?.baseUnit ?? BaseUnit.UNSPECIFIED
      const quantity = movement.quantity?.milli ?? 0n
      return {
        movement,
        at: movement.occurredAt ? dateTime.format(timestampDate(movement.occurredAt)) : '',
        receipt: movement.type === StockMovementType.RECEIPT,
        quantity: `${quantity > 0n ? '+' : ''}${formatQuantity(quantity, unit)}`,
        balance: formatQuantity(movement.balanceAfter?.milli ?? 0n, unit),
        detail: movementDetail(movement, unit, this.packNames().get(movement.packUnitId)),
      }
    }),
  )
}

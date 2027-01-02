import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core'
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'
import { FormsModule } from '@angular/forms'
import { InventoryService, type StockBalance, type StockMovement, StockMovementType } from '@vietstar/api-client/operations/inventory'
import { BaseUnit } from '@vietstar/api-client/operations/values'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { enteredUnitLabel, formatMilli, formatQuantity, formatUnitCost, baseUnitLabel } from '../../../core/operations/values'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { injectQuery } from '../../../core/query/query'
import { injectUrlState } from '../../../core/routing/url-state'
import { CurrentUser } from '../../../core/session/current-user'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DayRange, dayRangeProblem } from '../../../shared/ui/day-range'
import { DateTime } from '../../../shared/ui/form-field'
import { ListStatus } from '../../../shared/ui/list-status'
import { MoreFilters } from '../../../shared/ui/more-filters'
import { type QueryLike, QueryState } from '../../../shared/ui/query-state'
import { type SortColumn, SortHeader, sortOf } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { type PlaceholderColumn, TablePlaceholder } from '../../../shared/ui/table-placeholder'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { MovementSource } from './movement-source'

const dateTime = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short' })

const TYPES = [
  { value: StockMovementType.UNSPECIFIED, code: '', label: 'Tất cả' },
  { value: StockMovementType.RECEIPT, code: 'receipt', label: 'Nhập kho' },
  { value: StockMovementType.SALE_CONSUMPTION, code: 'consumption', label: 'Pha chế' },
  { value: StockMovementType.BATCH_CONSUMPTION, code: 'batch-out', label: 'Xuất bột pha mẻ' },
  { value: StockMovementType.BATCH_PRODUCTION, code: 'batch-in', label: 'Nhập cà phê pha' },
] as const
const COLUMNS: readonly SortColumn[] = [{ key: 'occurred_at', label: 'Thời điểm' }]

/** The columns of the movements, with a cell's line in each. */
const PLACEHOLDER_COLUMNS: readonly PlaceholderColumn[] = [
  { title: 'Thời điểm', lines: ['h-5 w-28'], sortable: true },
  { title: 'Loại', lines: ['h-5.5 w-16'] },
  { title: 'Số lượng', lines: ['h-5 w-16'], end: true },
  { title: 'Tồn sau', lines: ['h-5 w-20'], end: true },
  { title: 'Chi tiết', lines: ['h-5 w-40'] },
]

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
  if (movement.sourceType === 'coffee_batch') return `Mẻ ${movement.sourceId}`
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
 * the cursor footer: the movements behind a balance (AC-US-POS-022). Without an ingredient yet the
 * filters are there already and the table waits.
 */
@Component({
  selector: 'vs-stock-movements',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    CursorFooter,
    DayRange,
    DateTime,
    ListStatus,
    MoreFilters,
    QueryState,
    SortHeader,
    EmptyState,
    MovementSource,
    TablePlaceholder,
    TableScroll,
  ],
  template: `
    <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3" role="search" aria-label="Lọc lịch sử kho">
      <div class="flex flex-wrap items-start gap-3">
        <div class="space-y-1">
          <label for="movement-ingredient" class="block text-label-md text-muted">Nguyên liệu</label>
          <select
            id="movement-ingredient"
            class="vs-native-select w-56"
            [disabled]="!ingredientId()"
            [ngModel]="ingredientId()"
            (ngModelChange)="ingredientChange.emit($event)"
          >
            @for (balance of balances(); track balance.ingredientId) {
              <option [value]="balance.ingredientId">{{ balance.ingredientName }}</option>
            }
          </select>
        </div>
        <vs-more-filters [count]="(type().code ? 1 : 0) + (fromDay() || toDay() ? 1 : 0)" [attention]="!!problem()">
          <div class="space-y-1">
            <label for="movement-type" class="block text-label-md text-muted">Loại</label>
            <select
              id="movement-type"
              class="vs-native-select w-full sm:w-40"
              [ngModel]="type().code"
              (ngModelChange)="url.go({ type: $event })"
            >
              @for (t of types; track t.value) {
                <option [value]="t.code">{{ t.label }}</option>
              }
            </select>
          </div>
          <vs-day-range
            controlId="movement"
            [from]="fromDay()"
            [to]="toDay()"
            (fromChange)="url.go({ from: $event })"
            (toChange)="url.go({ to: $event })"
          />
        </vs-more-filters>
      </div>
      <vs-list-status
        [count]="pages.page() ? rows().length + ' biến động trên trang này' : ''"
        [filtered]="filtered()"
        [columns]="columns"
        [sort]="order()"
        fallback="-occurred_at"
        (sortChange)="url.go({ sort: $event })"
        (cleared)="url.go({ type: '', from: '', to: '' })"
      />
    </div>
    @if (!problem()) {
      <vs-query-state [query]="listed" [loading]="placeholder" loadingLabel="Đang tải lịch sử kho…">
        <ng-template>
          <div class="overflow-hidden rounded-md border border-border bg-surface">
            <vs-table-scroll>
              <nz-table
                #table
                class="block min-w-160"
                [nzData]="rows()"
                [nzFrontPagination]="false"
                [nzShowPagination]="false"
                [nzNoResult]="empty"
                nzSize="middle"
              >
                <caption class="sr-only">
                  Lịch sử kho
                </caption>
                <thead>
                  <tr>
                    <th vsSort="occurred_at" fallback="-occurred_at" [sort]="order()" (sortChange)="url.go({ sort: $event })">Thời điểm</th>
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
                        <nz-tag [nzColor]="row.increase ? 'success' : 'processing'">{{ row.label }}</nz-tag>
                      </td>
                      <td class="text-right whitespace-nowrap tabular-nums">{{ row.quantity }}</td>
                      <td class="text-right whitespace-nowrap tabular-nums">{{ row.balance }}</td>
                      <td class="text-body-sm text-muted">
                        {{ row.detail }}
                        @if (row.sale && canReadOrders() && row.movement.sourceId) {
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
            </vs-table-scroll>
            <ng-template #empty
              ><vs-empty-state [title]="filtered() ? 'Không có biến động kho phù hợp với bộ lọc' : 'Chưa có biến động kho'"
            /></ng-template>
            <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
          </div>
        </ng-template>
      </vs-query-state>
      <ng-template #placeholder>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <vs-table-placeholder [columns]="placeholderColumns" />
        </div>
      </ng-template>
    }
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
  /** Empty while the balances load. */
  readonly ingredientId = input.required<string>()
  readonly ingredientChange = output<string>()
  /** The balances are asked for again, when it is them the movements wait for. */
  readonly retry = output()
  protected readonly placeholderColumns = PLACEHOLDER_COLUMNS
  protected readonly types = TYPES
  protected readonly columns = COLUMNS
  /** The filters and the order live in the address. */
  protected readonly url = injectUrlState()
  protected readonly type = computed(() => TYPES.find((type) => type.code === this.url.param('type')) ?? TYPES[0])
  protected readonly order = computed(() => sortOf(COLUMNS, this.url.param('sort'), '-occurred_at'))
  protected readonly pageSize = signal(25)
  protected readonly fromDay = computed(() => this.url.param('from'))
  protected readonly toDay = computed(() => this.url.param('to'))
  protected readonly problem = computed(() => dayRangeProblem(this.fromDay(), this.toDay()))
  protected readonly filtered = computed(() => !!(this.type().code || this.fromDay() || this.toDay()))
  protected readonly canReadOrders = computed(() => this.currentUser.canAt(P.ordersRead, this.branchId()))
  /** The consumption whose order is shown. */
  protected readonly source = linkedSignal<string, StockMovement | undefined>({
    source: () => this.branchId(),
    computation: () => undefined,
  })

  protected readonly pages = injectCursorPages(() => {
    if (this.problem() || !this.ingredientId()) return null
    const period = periodBounds(this.fromDay(), this.toDay())
    const input = {
      branchId: this.branchId(),
      ingredientId: this.ingredientId(),
      type: this.type().value,
      from: period.from && timestampFromDate(period.from),
      to: period.to && timestampFromDate(period.to),
      pageSize: this.pageSize(),
      oldestFirst: this.order() === 'occurred_at',
    }
    return {
      method: InventoryService.method.listStockMovements,
      input: (pageToken: string) => ({ ...input, pageToken }),
      nextPageToken: (page: { nextPageToken: string }) => page.nextPageToken,
    }
  })

  /** The movements as the table waits for them: the ingredient comes with the balances. */
  protected readonly listed: QueryLike = {
    isPending: computed(() => !this.ingredientId() || this.pages.isPending()),
    isError: this.pages.isError,
    isFetching: this.pages.isFetching,
    isOutdated: this.pages.isOutdated,
    keepsFrame: true,
    error: this.pages.error,
    refetch: () => {
      if (this.ingredientId()) this.pages.refetch()
      else this.retry.emit()
    },
  }

  private readonly byIngredient = computed(() => new Map(this.balances().map((balance) => [balance.ingredientId, balance])))
  /** Pack unit names, for receipts entered in one; the list needs `operations.ingredients.read`. */
  private readonly ingredientList = injectQuery(() =>
    this.ingredientId() && this.currentUser.can(P.ingredientsRead) ? { method: InventoryService.method.listIngredients, input: {} } : null,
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
        label: TYPES.find((type) => type.value === movement.type)?.label ?? '',
        sale: movement.type === StockMovementType.SALE_CONSUMPTION,
        increase: quantity > 0n,
        quantity: `${quantity > 0n ? '+' : ''}${formatQuantity(quantity, unit)}`,
        balance: formatQuantity(movement.balanceAfter?.milli ?? 0n, unit),
        detail: movementDetail(movement, unit, this.packNames().get(movement.packUnitId)),
      }
    }),
  )
}

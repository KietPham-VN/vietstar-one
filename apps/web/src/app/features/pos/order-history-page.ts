import { ChangeDetectionStrategy, Component, computed, effect, inject, input, untracked } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { LucideChevronLeft, LucideChevronRight } from '@lucide/angular'
import { type Order, OrderService, PaymentStatus } from '@vietstar/api-client/operations/orders'
import { errorMessage } from '../../core/errors'
import { P } from '../../core/identity/permissions'
import { orderNumber } from '../../core/operations/status'
import { businessDate, formatBusinessDate, formatVnd } from '../../core/operations/values'
import { injectCursorPages } from '../../core/query/cursor-pages'
import { QueryState } from '../../shared/ui/query-state'
import { EmptyState } from '../../shared/ui/states'
import { modifierNames } from './modifier-choice'
import { PosSession } from './pos-session'
import { PaymentTag, PreparationTag } from './pos-tags'

const PAGE_SIZE = 25
const DEFAULT_TIME_ZONE = 'Asia/Ho_Chi_Minh'

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/

/** `2026-02-28`, but not `2026-02-31`: a day that exists, which is what the server accepts. */
export function isCalendarDate(value: string): boolean {
  const match = DATE_PATTERN.exec(value)
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
}
/** The `date` parameter that lists every day. */
const ALL_DAYS = 'all'

/** The payment filters of the history, with the `payment` parameter of each (none for every order). */
export const HISTORY_FILTERS = [
  { status: PaymentStatus.UNSPECIFIED, param: undefined, label: 'Tất cả' },
  { status: PaymentStatus.UNPAID, param: 'unpaid', label: 'Chưa thanh toán' },
  { status: PaymentStatus.PAID, param: 'paid', label: 'Đã thanh toán' },
] as const

/** `2 × Cà phê sữa · M (Ít đường, Trân châu), 1 × Trà đào`: the lines of an order in one sentence. */
export function linesSummary(order: Order): string {
  return order.lines
    .map((line) => {
      const size = line.variantName ? ' · ' + line.variantName : ''
      const modifiers = line.modifiers.length > 0 ? ` (${modifierNames(line)})` : ''
      return `${line.quantity} × ${line.itemName}${size}${modifiers}`
    })
    .join(', ')
}

/**
 * The order history of a branch (`/pos/:branch/orders`, ListOrders): every order, newest first, a page at a time, with
 * its payment and preparation status. An order served before it was paid leaves the preparation list; here it is found
 * again and opened at the counter to collect its payment. Filtering by business date and payment status is the
 * server's; the filters are in the address (`?date=`, `?payment=`), so coming back from an order keeps them.
 */
@Component({
  selector: 'vs-order-history-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideChevronLeft, LucideChevronRight, QueryState, EmptyState, PaymentTag, PreparationTag],
  host: { class: 'flex min-h-0 flex-1 flex-col gap-pos-gap p-4' },
  template: `
    <h1 class="sr-only">Lịch sử đơn</h1>
    <vs-query-state class="flex min-h-0 flex-1 flex-col gap-pos-gap" [query]="session.branchesQuery">
      <ng-template>
        @if (!session.branch()) {
          <div class="mx-auto max-w-lg space-y-4 p-8">
            <vs-empty-state
              title="Không xem được đơn hàng tại chi nhánh này"
              description="Chi nhánh không tồn tại, đã ngừng hoạt động hoặc bạn không có quyền xem đơn hàng tại đó."
            />
            <a class="vs-button vs-button-secondary" routerLink="/pos">Chọn chi nhánh khác</a>
          </div>
        } @else {
          <div class="flex flex-wrap items-center gap-pos-gap">
            <div class="flex flex-wrap gap-pos-gap" role="group" aria-label="Lọc theo thanh toán">
              @for (f of filters; track f.status) {
                <button
                  type="button"
                  class="vs-button border"
                  [class]="pressedClass(paymentStatus() === f.status)"
                  [attr.aria-pressed]="paymentStatus() === f.status"
                  (click)="go({ payment: f.param })"
                >
                  {{ f.label }}
                </button>
              }
            </div>
            <div class="flex flex-wrap items-center gap-pos-gap">
              <label for="history-date" class="text-label-lg">Ngày</label>
              <input
                id="history-date"
                type="date"
                class="h-control rounded-sm border border-border-strong bg-surface px-3 disabled:opacity-45"
                [value]="day()"
                [max]="today()"
                [disabled]="allDays()"
                (change)="pickDay($event)"
              />
              <button
                type="button"
                class="vs-button border"
                [class]="pressedClass(allDays())"
                [attr.aria-pressed]="allDays()"
                (click)="go({ date: allDays() ? undefined : allParam })"
              >
                Mọi ngày
              </button>
            </div>
            <button type="button" class="vs-button vs-button-secondary ml-auto" (click)="pages.refetch()">Làm mới</button>
          </div>
          <vs-query-state class="flex min-h-0 flex-1 flex-col gap-pos-gap" [query]="pages">
            <ng-template>
              @if (rows().length === 0) {
                <vs-empty-state title="Không có đơn nào" [description]="emptyText()">
                  @if (filtered()) {
                    <button type="button" class="vs-button vs-button-secondary" (click)="go({ date: allParam, payment: undefined })">
                      Xem tất cả đơn
                    </button>
                  }
                </vs-empty-state>
              } @else {
                <ul class="min-h-0 divide-y divide-border overflow-y-auto rounded-md border border-border bg-surface" aria-label="Đơn hàng">
                  @for (order of rows(); track order.id) {
                    <li class="flex items-center gap-4 px-4 py-3" [attr.aria-label]="'Vé ' + order.ticket + ', ' + code(order)">
                      <div class="w-32 shrink-0">
                        <p class="text-headline-sm">Vé {{ order.ticket }}</p>
                        <code class="block font-mono text-label-sm break-all text-muted">{{ code(order) }}</code>
                      </div>
                      <div class="min-w-0 flex-1 space-y-1">
                        <p>{{ summary(order) || 'Chưa có món nào' }}</p>
                        <p class="text-body-sm text-muted tabular-nums">{{ when(order) }}</p>
                        <div class="flex flex-wrap gap-2 pt-1">
                          <vs-payment-tag [status]="order.paymentStatus" />
                          <vs-preparation-tag [status]="order.fulfillmentStatus" />
                        </div>
                      </div>
                      <span class="shrink-0 text-right text-headline-sm tabular-nums">{{ vnd(order.totalVnd) }} đ</span>
                      @if (canSell()) {
                        <a
                          class="vs-button vs-button-secondary shrink-0"
                          [routerLink]="['/pos', branch()]"
                          [queryParams]="{ order: order.id }"
                          [attr.aria-label]="'Mở đơn vé ' + order.ticket + ', ' + code(order)"
                          >Mở đơn</a
                        >
                      }
                    </li>
                  }
                </ul>
              }
              @if (pages.hasPrevious() || pages.hasNext()) {
                <nav class="flex flex-wrap items-center justify-end gap-pos-gap" aria-label="Phân trang">
                  @if (pages.nextError() !== undefined) {
                    <p role="alert" class="mr-auto text-on-error-container">Không tải được trang tiếp theo: {{ nextErrorText() }}</p>
                  }
                  <span class="text-body-sm text-muted tabular-nums" aria-live="polite">Trang {{ pages.pageIndex() + 1 }}</span>
                  <button
                    type="button"
                    class="vs-button vs-button-secondary"
                    [disabled]="!pages.hasPrevious() || pages.busy()"
                    (click)="pages.previous()"
                  >
                    <svg lucideChevronLeft aria-hidden="true"></svg>Trước
                  </button>
                  <button
                    type="button"
                    class="vs-button vs-button-secondary"
                    [disabled]="!pages.hasNext() || pages.busy()"
                    [attr.aria-busy]="pages.busy()"
                    (click)="pages.next()"
                  >
                    Sau<svg lucideChevronRight aria-hidden="true"></svg>
                  </button>
                </nav>
              }
            </ng-template>
          </vs-query-state>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class OrderHistoryPage {
  private readonly router = inject(Router)
  protected readonly session = inject(PosSession)
  /** The route's branch code. */
  readonly branch = input.required<string>()
  /** The `date` query parameter: a business date, `all` for every day, today when absent or malformed. */
  readonly date = input<string>()
  /** The `payment` query parameter: `unpaid`, `paid`, or every order when absent. */
  readonly payment = input<string>()
  /** Opening an order at the counter needs everything the selling page does, at the branch. */
  protected readonly canSell = computed(() => {
    const branch = this.session.branch()
    return !!branch && this.session.mayOpen('sell', branch.id)
  })

  protected readonly filters = HISTORY_FILTERS
  protected readonly vnd = formatVnd
  protected readonly summary = linesSummary
  protected readonly allParam = ALL_DAYS
  protected readonly paymentStatus = computed<PaymentStatus>(
    () => HISTORY_FILTERS.find((f) => f.param === this.payment())?.status ?? PaymentStatus.UNSPECIFIED,
  )
  protected readonly allDays = computed(() => this.date() === ALL_DAYS)
  private readonly timeZone = computed(() => this.session.branch()?.timeZone || DEFAULT_TIME_ZONE)
  /** Today's business date at the branch. */
  protected readonly today = computed(() => businessDate(this.timeZone(), new Date(this.session.now())))
  /** The day in the address; today without one. */
  protected readonly day = computed(() => {
    const date = this.date()
    return date && isCalendarDate(date) ? date : this.today()
  })
  /** Something other than every order of every day is listed. */
  protected readonly filtered = computed(() => !this.allDays() || this.paymentStatus() !== PaymentStatus.UNSPECIFIED)

  /** Nothing is asked until the branch is known: the list of branches may still load, or have failed. */
  protected readonly pages = injectCursorPages(() => {
    const branchId = this.session.branch()?.id
    if (!branchId) return null
    const businessDate = this.allDays() ? '' : this.day()
    const paymentStatus = this.paymentStatus()
    return {
      method: OrderService.method.listOrders,
      input: (pageToken) => ({ branchId, businessDate, paymentStatus, pageSize: PAGE_SIZE, pageToken }),
      nextPageToken: (page) => page.nextPageToken,
    }
  })
  protected readonly rows = computed(() => this.pages.page()?.orders ?? [])
  protected readonly nextErrorText = computed(() => errorMessage(this.pages.nextError()))
  protected readonly emptyText = computed(() => {
    const day = this.allDays() ? '' : ` trong ngày ${formatBusinessDate(this.day())}`
    if (this.paymentStatus() === PaymentStatus.UNPAID) return `Không có đơn chưa thanh toán${day}.`
    if (this.paymentStatus() === PaymentStatus.PAID) return `Không có đơn đã thanh toán${day}.`
    return this.allDays() ? 'Chi nhánh chưa có đơn nào.' : `Chưa có đơn nào${day}.`
  })
  private readonly time = computed(
    () => new Intl.DateTimeFormat('vi-VN', { hour: '2-digit', minute: '2-digit', timeZone: this.timeZone() }),
  )

  constructor() {
    effect(() => {
      this.session.branchCode.set(this.branch())
      this.session.permission.set(P.ordersRead)
    })
    effect(() => {
      const code = this.session.branch()?.code
      const filters = { date: this.date(), payment: this.payment() }
      if (code) {
        untracked(() => {
          this.session.historyFilters.update((saved) => ({ ...saved, [code]: filters }))
        })
      }
    })
    effect(() => {
      // A further page that fails leaves the first page's query untouched, so both are read. Asking for it again
      // clears its error at once: nothing is reported until that request ends, so the banner stays meanwhile.
      if (this.pages.busy() || this.pages.isFetching()) return
      const error = this.pages.error() ?? this.pages.nextError()
      const answered = this.pages.page() !== undefined
      if (error !== undefined || answered) {
        untracked(() => {
          this.session.report(error)
        })
      }
    })
  }

  protected pressedClass(pressed: boolean): string {
    return pressed
      ? 'border-primary bg-primary-container text-on-primary-container'
      : 'border-border-strong bg-surface text-foreground hover:bg-surface-subtle'
  }

  protected pickDay(event: Event): void {
    // A cleared date field goes back to today.
    this.go({ date: (event.target as HTMLInputElement).value || undefined })
  }

  /** Changes the filters in the address; a filter not named keeps its value. */
  protected go(change: { date?: string; payment?: string }): void {
    const queryParams = {
      date: 'date' in change ? change.date : this.date(),
      payment: 'payment' in change ? change.payment : this.payment(),
    }
    void this.router.navigate([], { queryParams, replaceUrl: true })
  }

  protected code(order: Order): string {
    return orderNumber(this.session.branch()?.code ?? '', order.number)
  }

  /** `09:41`, with the business date before it when every day is listed. */
  protected when(order: Order): string {
    const at = order.createdAt ? this.time().format(Number(order.createdAt.seconds) * 1000) : ''
    return this.allDays() ? `${formatBusinessDate(order.businessDate)} ${at}`.trim() : at
  }
}

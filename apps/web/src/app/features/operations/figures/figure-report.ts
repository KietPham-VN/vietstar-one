import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core'
import type { Branch } from '@vietstar/api-client/operations/branches'
import type { DailyFigures } from '@vietstar/api-client/operations/reports'
import { NzTabsModule } from 'ng-zorro-antd/tabs'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { branchDateTime, DEFAULT_TIME_ZONE } from '../../../core/operations/shift-time'
import { formatBusinessDate, formatQuantity, formatVnd } from '../../../core/operations/values'
import { Panel } from '../../../shared/ui/page-header'
import { EmptyState } from '../../../shared/ui/states'
import { FigureFlow } from './figure-flow'
import { type FigureKind, FigureTable } from './figure-table'

interface FigureTab {
  kind: FigureKind
  title: string
  label: string
  count: number
}

/** The transaction lists behind the totals, one tab each; the drawer's only while a shift is open. */
export function figureTabs(f: DailyFigures): FigureTab[] {
  const tabs: FigureTab[] = [
    { kind: 'bookings', title: 'Đơn đã tạo', label: 'Các đơn đã tạo', count: f.bookings.length },
    { kind: 'served', title: 'Món đã giao', label: 'Các món đã giao', count: f.servedLines.length },
    { kind: 'collections', title: 'Tiền thu', label: 'Các lần thu tiền', count: f.collections.length },
    { kind: 'prepaid', title: 'Đã thu, chưa giao', label: 'Món đã thu tiền, chưa giao', count: f.prepaidOpenLines.length },
    { kind: 'unpaid', title: 'Đã giao, chưa thu', label: 'Món đã giao, chưa thu tiền', count: f.unpaidServedLines.length },
  ]
  if (f.expectedDrawerCashVnd !== undefined) {
    tabs.push({ kind: 'drawer', title: 'Két tiền', label: 'Các khoản trong két', count: f.drawerEntries.length })
  }
  return tabs
}

/** The lists dated by the selected day; the others are as of now, whatever the day. */
const DAY_KINDS: ReadonlySet<FigureKind> = new Set<FigureKind>(['bookings', 'served', 'collections'])

/** One amount of the report with its unit; a bar on the same line stands in for it while it loads, never a zero. */
@Component({
  selector: 'vs-figure-amount',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (amount() !== undefined) {
      <span class="text-foreground" [class]="size()" [attr.data-figure]="name()">{{ amount() }}</span>
      <span class="ml-1 text-label-md text-muted">{{ unit() }}</span>
    } @else {
      <span class="flex h-[1lh] items-center" [class]="size()"><span class="vs-skeleton block h-4 w-28"></span></span>
    }
  `,
})
export class FigureAmount {
  readonly name = input.required<string>()
  /** Formatted; none while the figures load. */
  readonly amount = input.required<string | undefined>()
  readonly unit = input('VND')
  readonly size = input<'text-headline-lg' | 'text-headline-md'>('text-headline-md')
}

/**
 * The figures of one branch and one business date. Without `figures` yet, the same report with its headings and labels
 * and a placeholder for each value, so the loaded report takes the place of the pending one without moving anything
 * whose size is known. It is shown inside a loading frame then: nothing in it can be used.
 *
 * Layout: two sections that never mix. "Kết quả ngày …" holds the selected day: its three totals, the ordered, served
 * and collected amounts as bars on one scale, and the transactions behind them. "Hiện tại" holds what the server
 * answers as of now whatever the day: the open shift's drawer, the prepayments, the receivable and the stock.
 */
@Component({
  selector: 'vs-figure-report',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NzTabsModule, NzTagModule, Panel, EmptyState, FigureAmount, FigureFlow, FigureTable],
  template: `
    <section aria-labelledby="figures-day" class="space-y-4">
      <vs-panel>
        <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
          <h2 id="figures-day" class="text-headline-sm text-foreground">Kết quả ngày {{ dateText() }}</h2>
          <p class="m-0 w-full text-label-md text-muted sm:w-auto">
            @if (branch(); as current) {
              {{ current.name }} ({{ current.code }})
            } @else {
              <span class="vs-skeleton inline-block h-3 w-28"></span>
            }
          </p>
        </div>
        <dl class="m-0 grid gap-px bg-border sm:grid-cols-3">
          <div class="bg-surface px-4 py-4">
            <dt class="text-label-md text-muted">Doanh thu bán hàng</dt>
            <dd class="m-0 mt-1">
              <vs-figure-amount name="gross-sales" size="text-headline-lg" [amount]="vnd(figures()?.grossSalesVnd)" />
              <span class="mt-1 block text-body-sm text-muted">Món đã giao khách trong ngày</span>
            </dd>
          </div>
          <div class="bg-surface px-4 py-4">
            <dt class="text-label-md text-muted">Tiền thu</dt>
            <dd class="m-0 mt-1">
              <vs-figure-amount name="cash-collections" size="text-headline-lg" [amount]="vnd(figures()?.cashCollectionsVnd)" />
              <span class="mt-1 block text-body-sm text-muted">Tiền mặt, kể cả trả trước cho món chưa giao</span>
            </dd>
          </div>
          <div class="bg-surface px-4 py-4">
            <dt class="text-label-md text-muted">Số đơn đã tạo</dt>
            <dd class="m-0 mt-1">
              <vs-figure-amount name="orders-booked" size="text-headline-lg" unit="đơn" [amount]="figures()?.ordersBooked?.toString()" />
              <span class="mt-1 block text-body-sm text-muted">
                Trị giá
                @if (figures(); as f) {
                  <span class="tabular-nums" data-figure="booked-value">{{ vnd(f.bookedValueVnd) }}</span> VND
                } @else {
                  <span class="vs-skeleton inline-block h-3 w-16"></span>
                }
              </span>
            </dd>
          </div>
        </dl>
      </vs-panel>
      <div class="grid items-start gap-4 xl:grid-cols-2">
        <vs-panel class="min-w-0" title="Đặt, giao và thu trong ngày" description="Ba tổng tiền của ngày đã chọn trên cùng một thang VND.">
          <vs-figure-flow [figures]="figures()" />
        </vs-panel>
        <vs-panel class="min-w-0" title="Giao dịch trong ngày" description="Các giao dịch cộng thành từng tổng ở trên.">
          <ng-container
            [ngTemplateOutlet]="lists"
            [ngTemplateOutletContext]="{ $implicit: dayLists(), lines: dayLines, reserve: 'min-h-55' }"
          />
        </vs-panel>
      </div>
    </section>

    <section aria-labelledby="figures-now" class="mt-6 space-y-4" data-testid="figures-now">
      <div>
        <h2 id="figures-now" class="m-0 text-headline-sm text-foreground">Hiện tại</h2>
        <p class="m-0 text-body-sm text-muted">Tính đến lúc tải số liệu, không theo ngày đã chọn.</p>
      </div>
      <div class="grid items-start gap-4 xl:grid-cols-2">
        <vs-panel class="min-w-0" title="Két tiền và khoản chưa hoàn tất">
          <dl class="m-0 grid gap-px bg-border sm:grid-cols-3">
            <div class="bg-surface px-4 py-4">
              <dt class="text-label-md text-muted">Két tiền ca đang mở</dt>
              <dd class="m-0 mt-1">
                @if (figures() && figures()?.expectedDrawerCashVnd === undefined) {
                  <span class="block text-headline-sm text-muted">Chưa mở ca</span>
                  <span class="mt-1 block text-body-sm text-muted">Két tiền chỉ có khi chi nhánh mở ca.</span>
                } @else {
                  <vs-figure-amount name="drawer" [amount]="vnd(figures()?.expectedDrawerCashVnd)" />
                  @if (figures()) {
                    <span class="mt-1 block text-body-sm text-muted" data-testid="figures-shift">{{ shiftText() }}</span>
                  } @else {
                    <span class="mt-1 flex h-4 items-center"><span class="vs-skeleton block h-3 w-24"></span></span>
                  }
                }
              </dd>
            </div>
            <div class="bg-surface px-4 py-4">
              <dt class="text-label-md text-muted">Đã thu, món chưa giao</dt>
              <dd class="m-0 mt-1"><vs-figure-amount name="prepayments" [amount]="vnd(figures()?.prepaymentsNotServedVnd)" /></dd>
            </div>
            <div class="bg-surface px-4 py-4">
              <dt class="text-label-md text-muted">Đã giao, chưa thu</dt>
              <dd class="m-0 mt-1"><vs-figure-amount name="unpaid-served" [amount]="vnd(figures()?.unpaidServedSalesVnd)" /></dd>
            </div>
          </dl>
          <div class="border-t border-border">
            <ng-container
              [ngTemplateOutlet]="lists"
              [ngTemplateOutletContext]="{ $implicit: currentLists(), lines: currentLines, reserve: 'min-h-30' }"
            />
          </div>
        </vs-panel>
        <vs-panel title="Tồn kho hiện tại" class="min-w-0">
          @if (figures()?.stockBalances?.length === 0) {
            <vs-empty-state title="Chi nhánh chưa có tồn kho" />
          } @else {
            <ul class="divide-y divide-border" aria-label="Tồn kho hiện tại">
              @for (b of figures()?.stockBalances; track b.ingredientId) {
                <li class="flex items-center justify-between gap-3 px-4 py-2.5 text-body-md">
                  <span class="min-w-0 break-words text-foreground">{{ b.ingredientName }}</span>
                  <span class="flex shrink-0 items-center gap-2">
                    @if (b.negative) {
                      <nz-tag nzColor="error">Âm kho</nz-tag>
                    }
                    <span class="tabular-nums" [class.text-error]="b.negative">{{ quantity(b.quantity?.milli, b.baseUnit) }}</span>
                  </span>
                </li>
              } @empty {
                @for (row of placeholders; track row) {
                  <li class="flex h-10 items-center justify-between gap-3 px-4">
                    <span class="vs-skeleton block h-3 w-32"></span><span class="vs-skeleton block h-3 w-16"></span>
                  </li>
                }
              }
            </ul>
          }
        </vs-panel>
      </div>
    </section>

    <!-- The same height is reserved before and after: up to four transactions, or another tab, move nothing below. -->
    <ng-template #lists let-tabs let-lines="lines" let-reserve="reserve">
      <div [class]="reserve">
        @if (figures(); as f) {
          <nz-tabs class="px-4" nzSize="small">
            @for (tab of tabs; track tab.kind) {
              <nz-tab [nzTitle]="tab.title + ' (' + tab.count + ')'">
                <ng-template nz-tab>
                  <vs-figure-table
                    [kind]="tab.kind"
                    [label]="tab.label"
                    [figures]="f"
                    [branchCode]="branch()?.code ?? ''"
                    [timeZone]="timeZone()"
                  />
                </ng-template>
              </nz-tab>
            }
          </nz-tabs>
        } @else {
          <div class="px-4" data-placeholder="transactions">
            <div class="mb-4 flex h-9 items-center gap-8 border-b border-border">
              <span class="vs-skeleton block h-3 w-24"></span><span class="vs-skeleton block h-3 w-24"></span>
            </div>
            @for (row of lines; track row) {
              <div class="flex h-8 items-center gap-4 border-b border-border last:border-b-0">
                <span class="vs-skeleton block h-3 flex-1"></span><span class="vs-skeleton block h-3 flex-1"></span
                ><span class="vs-skeleton block h-3 w-16"></span>
              </div>
            }
          </div>
        }
      </div>
    </ng-template>
  `,
})
export class FigureReport {
  /** The server's figures; none while they load. */
  readonly figures = input<DailyFigures>()
  /** The branch asked for; none while the branches load. */
  readonly branch = input<Branch>()
  /** The day asked for (`YYYY-MM-DD`); empty while it depends on the branch. */
  readonly day = input.required<string>()
  protected readonly vnd = (amount: bigint | undefined) => (amount === undefined ? undefined : formatVnd(amount))
  protected readonly quantity = formatQuantity
  protected readonly placeholders = [1, 2, 3, 4]
  /** The lines of a list that is still loading, its headers included; an open shift has at least its opening cash. */
  protected readonly dayLines = [1, 2, 3, 4, 5]
  protected readonly currentLines = [1, 2]
  protected readonly dateText = computed(() => formatBusinessDate(this.figures()?.businessDate ?? this.day()))
  protected readonly timeZone = computed(() => this.branch()?.timeZone || DEFAULT_TIME_ZONE)
  private readonly tabs = computed(() => {
    const f = this.figures()
    return f ? figureTabs(f) : []
  })
  protected readonly dayLists = computed(() => this.tabs().filter((tab) => DAY_KINDS.has(tab.kind)))
  protected readonly currentLists = computed(() => this.tabs().filter((tab) => !DAY_KINDS.has(tab.kind)))
  /** The open shift starts with its opening cash (OpenShift records both at one instant). */
  protected readonly shiftText = computed(() => {
    const at = this.figures()?.drawerEntries.find((entry) => entry.type === 'opening')?.recordedAt
    return at ? `Ca mở ${branchDateTime(at, this.timeZone())}` : 'Chưa rõ giờ mở ca'
  })
}

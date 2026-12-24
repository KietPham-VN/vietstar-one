import { NgTemplateOutlet } from '@angular/common'
import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { Router } from '@angular/router'
import type { DailyFigures } from '@vietstar/api-client/operations/reports'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { NzTabsModule } from 'ng-zorro-antd/tabs'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { branchDateTime, DEFAULT_TIME_ZONE } from '../../../core/operations/shift-time'
import { businessDate, formatBusinessDate, formatQuantity, formatVnd } from '../../../core/operations/values'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectQuery } from '../../../core/query/query'
import { DayPicker } from '../../../shared/ui/day-picker'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'
import { FigureFlow } from './figure-flow'
import { type FigureKind, FigureTable } from './figure-table'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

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

/**
 * One branch's figures for one business date (GetDailyFigures), each total with the transactions it adds up. The
 * server computes every figure; bookings, sales and collections are dated by their own events, the receivable, the
 * prepayments, the drawer and the stock are as of now. No cost or profit figure exists before costing.
 *
 * Layout: two sections that never mix. "Kết quả ngày …" holds the selected day: its three totals, the ordered, served
 * and collected amounts as bars on one scale, and the transactions behind them. "Hiện tại" holds what the server
 * answers as of now whatever the day: the open shift's drawer, the prepayments, the receivable and the stock.
 */
@Component({
  selector: 'vs-figures-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    DayPicker,
    NzTabsModule,
    NzTagModule,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
    BranchChoicePanel,
    FigureFlow,
    FigureTable,
  ],
  template: `
    <vs-page-header
      title="Doanh thu trong ngày"
      description="Số liệu do máy chủ tính cho một chi nhánh và một ngày kinh doanh. Chưa có giá vốn và lợi nhuận."
    />
    <vs-query-state [query]="branches.query">
      <ng-template>
        <div class="mb-4 flex flex-wrap items-start gap-4">
          <vs-branch-choice controlId="figures-branch" purpose="xem doanh thu" [choice]="choice()" (changed)="go({ branch: $event })" />
          @if (selectedBranch()) {
            <div class="flex items-center gap-2">
              <label for="figures-date" class="text-label-md text-muted">Ngày kinh doanh</label>
              <vs-day-picker controlId="figures-date" [day]="day()" (dayChange)="go({ date: $event })" />
            </div>
          }
        </div>
        @if (selectedBranch(); as current) {
          <vs-query-state [query]="figures" [skeleton]="{ columns: 4 }">
            <ng-template>
              @if (figures.data()?.figures; as f) {
                <section aria-labelledby="figures-day" class="space-y-4">
                  <vs-panel>
                    <div class="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
                      <h2 id="figures-day" class="text-headline-sm text-foreground">Kết quả ngày {{ dateText(f.businessDate) }}</h2>
                      <p class="m-0 text-label-md text-muted">{{ current.name }} ({{ current.code }})</p>
                    </div>
                    <dl class="m-0 grid gap-px bg-border sm:grid-cols-3">
                      <div class="bg-surface px-4 py-4">
                        <dt class="text-label-md text-muted">Doanh thu bán hàng</dt>
                        <dd class="m-0 mt-1">
                          <span class="text-headline-lg text-foreground" data-figure="gross-sales">{{ vnd(f.grossSalesVnd) }}</span>
                          <span class="ml-1 text-label-md text-muted">VND</span>
                          <span class="mt-1 block text-body-sm text-muted">Món đã giao khách trong ngày</span>
                        </dd>
                      </div>
                      <div class="bg-surface px-4 py-4">
                        <dt class="text-label-md text-muted">Tiền thu</dt>
                        <dd class="m-0 mt-1">
                          <span class="text-headline-lg text-foreground" data-figure="cash-collections">{{
                            vnd(f.cashCollectionsVnd)
                          }}</span>
                          <span class="ml-1 text-label-md text-muted">VND</span>
                          <span class="mt-1 block text-body-sm text-muted">Tiền mặt, kể cả trả trước cho món chưa giao</span>
                        </dd>
                      </div>
                      <div class="bg-surface px-4 py-4">
                        <dt class="text-label-md text-muted">Số đơn đã tạo</dt>
                        <dd class="m-0 mt-1">
                          <span class="text-headline-lg text-foreground" data-figure="orders-booked">{{ f.ordersBooked }}</span>
                          <span class="ml-1 text-label-md text-muted">đơn</span>
                          <span class="mt-1 block text-body-sm text-muted">
                            Trị giá <span class="tabular-nums" data-figure="booked-value">{{ vnd(f.bookedValueVnd) }}</span> VND
                          </span>
                        </dd>
                      </div>
                    </dl>
                  </vs-panel>
                  <div class="grid items-start gap-4 xl:grid-cols-2">
                    <vs-panel
                      class="min-w-0"
                      title="Đặt, giao và thu trong ngày"
                      description="Ba tổng tiền của ngày đã chọn trên cùng một thang VND."
                    >
                      <vs-figure-flow [figures]="f" />
                    </vs-panel>
                    <vs-panel class="min-w-0" title="Giao dịch trong ngày" description="Các giao dịch cộng thành từng tổng ở trên.">
                      <ng-container [ngTemplateOutlet]="lists" [ngTemplateOutletContext]="{ $implicit: dayLists(), figures: f }" />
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
                            @if (f.expectedDrawerCashVnd !== undefined) {
                              <span class="text-headline-md text-foreground" data-figure="drawer">{{ vnd(f.expectedDrawerCashVnd) }}</span>
                              <span class="ml-1 text-label-md text-muted">VND</span>
                              <span class="mt-1 block text-body-sm text-muted" data-testid="figures-shift">{{ shiftText() }}</span>
                            } @else {
                              <span class="block text-headline-sm text-muted">Chưa mở ca</span>
                              <span class="mt-1 block text-body-sm text-muted">Két tiền chỉ có khi chi nhánh mở ca.</span>
                            }
                          </dd>
                        </div>
                        <div class="bg-surface px-4 py-4">
                          <dt class="text-label-md text-muted">Đã thu, món chưa giao</dt>
                          <dd class="m-0 mt-1">
                            <span class="text-headline-md text-foreground" data-figure="prepayments">{{
                              vnd(f.prepaymentsNotServedVnd)
                            }}</span>
                            <span class="ml-1 text-label-md text-muted">VND</span>
                          </dd>
                        </div>
                        <div class="bg-surface px-4 py-4">
                          <dt class="text-label-md text-muted">Đã giao, chưa thu</dt>
                          <dd class="m-0 mt-1">
                            <span class="text-headline-md text-foreground" data-figure="unpaid-served">{{
                              vnd(f.unpaidServedSalesVnd)
                            }}</span>
                            <span class="ml-1 text-label-md text-muted">VND</span>
                          </dd>
                        </div>
                      </dl>
                      <div class="border-t border-border">
                        <ng-container [ngTemplateOutlet]="lists" [ngTemplateOutletContext]="{ $implicit: currentLists(), figures: f }" />
                      </div>
                    </vs-panel>
                    <vs-panel title="Tồn kho hiện tại" class="min-w-0">
                      @if (f.stockBalances.length === 0) {
                        <vs-empty-state title="Chi nhánh chưa có tồn kho" />
                      } @else {
                        <ul class="divide-y divide-border" aria-label="Tồn kho hiện tại">
                          @for (b of f.stockBalances; track b.ingredientId) {
                            <li class="flex items-center justify-between gap-3 px-4 py-2.5 text-body-md">
                              <span class="min-w-0 truncate text-foreground">{{ b.ingredientName }}</span>
                              <span class="flex shrink-0 items-center gap-2">
                                @if (b.negative) {
                                  <nz-tag nzColor="error">Âm kho</nz-tag>
                                }
                                <span class="tabular-nums" [class.text-error]="b.negative">{{
                                  quantity(b.quantity?.milli, b.baseUnit)
                                }}</span>
                              </span>
                            </li>
                          }
                        </ul>
                      }
                    </vs-panel>
                  </div>
                </section>

                <ng-template #lists let-tabs let-figures="figures">
                  <nz-tabs class="px-4" nzSize="small">
                    @for (tab of tabs; track tab.kind) {
                      <nz-tab [nzTitle]="tab.title + ' (' + tab.count + ')'">
                        <ng-template nz-tab>
                          <vs-figure-table
                            [kind]="tab.kind"
                            [label]="tab.label"
                            [figures]="figures"
                            [branchCode]="current.code"
                            [timeZone]="timeZone()"
                          />
                        </ng-template>
                      </nz-tab>
                    }
                  </nz-tabs>
                </ng-template>
              }
            </ng-template>
          </vs-query-state>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class FiguresPage {
  private readonly router = inject(Router)
  /** The `branch` query parameter: a branch code. */
  readonly branch = input<string>()
  /** The `date` query parameter: a business date (`YYYY-MM-DD`). */
  readonly date = input<string>()
  protected readonly vnd = formatVnd
  protected readonly quantity = formatQuantity
  protected readonly dateText = formatBusinessDate
  protected readonly branches = injectBranches()
  protected readonly choice = workingBranch(this.branches.branches, P.reportsSales, this.branch)
  protected readonly selectedBranch = computed(() => this.choice().branch)
  protected readonly timeZone = computed(() => this.selectedBranch()?.timeZone || DEFAULT_TIME_ZONE)
  protected readonly day = computed(() => {
    const param = this.date()
    return param && DATE_PATTERN.test(param) ? param : businessDate(this.timeZone())
  })
  protected readonly figures = injectQuery(() => {
    const branch = this.selectedBranch()
    return branch ? { method: ReportService.method.getDailyFigures, input: { branchId: branch.id, businessDate: this.day() } } : null
  })
  private readonly shown = computed(() => this.figures.data()?.figures)
  private readonly tabs = computed(() => {
    const f = this.shown()
    return f ? figureTabs(f) : []
  })
  protected readonly dayLists = computed(() => this.tabs().filter((tab) => DAY_KINDS.has(tab.kind)))
  protected readonly currentLists = computed(() => this.tabs().filter((tab) => !DAY_KINDS.has(tab.kind)))
  /** The open shift starts with its opening cash (OpenShift records both at one instant). */
  protected readonly shiftText = computed(() => {
    const at = this.shown()?.drawerEntries.find((entry) => entry.type === 'opening')?.recordedAt
    return at ? `Ca mở ${branchDateTime(at, this.timeZone())}` : 'Chưa rõ giờ mở ca'
  })

  protected go(change: { branch?: string; date?: string }): void {
    const queryParams = { branch: change.branch ?? this.selectedBranch()?.code, date: change.date ?? this.day() }
    void this.router.navigate([], { queryParams, replaceUrl: true })
  }
}

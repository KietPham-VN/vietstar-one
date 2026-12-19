import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router } from '@angular/router'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { NzInputModule } from 'ng-zorro-antd/input'
import { P } from '../../../core/identity/permissions'
import { businessDate, formatBusinessDate, formatQuantity, formatVnd } from '../../../core/operations/values'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectQuery } from '../../../core/query/query'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'
import { FigureTable } from './figure-table'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * One branch's figures for one business date (GetDailyFigures), each total with the transactions it adds up. The
 * server computes every figure; bookings, sales and collections are dated by their own events, the receivable, the
 * prepayments, the drawer and the stock are as of now. No cost or profit figure exists before costing.
 */
@Component({
  selector: 'vs-figures-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormsModule, NzInputModule, PageHeader, Panel, QueryState, EmptyState, BranchChoicePanel, FigureTable],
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
              <input nz-input id="figures-date" type="date" class="w-44" [ngModel]="day()" (ngModelChange)="go({ date: $event })" />
            </div>
          }
        </div>
        @if (selectedBranch(); as current) {
          <vs-query-state [query]="figures" [skeleton]="{ columns: 4 }">
            <ng-template>
              @if (figures.data()?.figures; as f) {
                <p class="mb-3 text-body-sm text-muted">{{ current.code }} · ngày {{ dateText(f.businessDate) }}</p>
                <div class="grid gap-4 lg:grid-cols-2">
                  <vs-panel title="Đơn hàng trong ngày">
                    <dl class="grid grid-cols-2 gap-4 p-4">
                      <div>
                        <dt class="text-label-md text-muted">Số đơn đã tạo</dt>
                        <dd class="text-headline-md tabular-nums" data-figure="orders-booked">{{ f.ordersBooked }}</dd>
                      </div>
                      <div>
                        <dt class="text-label-md text-muted">Giá trị đơn đã tạo (VND)</dt>
                        <dd class="text-headline-md tabular-nums" data-figure="booked-value">{{ vnd(f.bookedValueVnd) }}</dd>
                      </div>
                    </dl>
                    <vs-figure-table kind="bookings" label="Các đơn đã tạo" [figures]="f" [branchCode]="current.code" />
                  </vs-panel>
                  <vs-panel title="Doanh thu bán hàng" description="Giá trị các món đã giao khách trong ngày.">
                    <p class="px-4 pt-4 text-headline-md tabular-nums" data-figure="gross-sales">{{ vnd(f.grossSalesVnd) }}</p>
                    <vs-figure-table kind="served" label="Các món đã giao" [figures]="f" [branchCode]="current.code" />
                  </vs-panel>
                  <vs-panel title="Tiền thu" description="Tiền mặt đã thu trong ngày, kể cả trả trước cho món chưa giao.">
                    <p class="px-4 pt-4 text-headline-md tabular-nums" data-figure="cash-collections">{{ vnd(f.cashCollectionsVnd) }}</p>
                    <vs-figure-table kind="collections" label="Các lần thu tiền" [figures]="f" [branchCode]="current.code" />
                    <dl class="grid grid-cols-2 gap-4 border-t border-border p-4">
                      <div>
                        <dt class="text-label-md text-muted">Đã thu, món chưa giao (VND)</dt>
                        <dd class="text-headline-sm tabular-nums" data-figure="prepayments">{{ vnd(f.prepaymentsNotServedVnd) }}</dd>
                      </div>
                      <div>
                        <dt class="text-label-md text-muted">Đã giao, chưa thu (VND)</dt>
                        <dd class="text-headline-sm tabular-nums" data-figure="unpaid-served">{{ vnd(f.unpaidServedSalesVnd) }}</dd>
                      </div>
                    </dl>
                    <vs-figure-table kind="prepaid" label="Món đã thu tiền, chưa giao" [figures]="f" [branchCode]="current.code" />
                    <vs-figure-table kind="unpaid" label="Món đã giao, chưa thu tiền" [figures]="f" [branchCode]="current.code" />
                  </vs-panel>
                  <vs-panel title="Két tiền ca đang mở" description="Tiền đầu ca cộng tiền mặt bán hàng của ca đang mở.">
                    @if (f.expectedDrawerCashVnd !== undefined) {
                      <p class="px-4 pt-4 text-headline-md tabular-nums" data-figure="drawer">{{ vnd(f.expectedDrawerCashVnd) }}</p>
                      <vs-figure-table kind="drawer" label="Các khoản trong két" [figures]="f" [branchCode]="current.code" />
                    } @else {
                      <p class="p-4 text-body-md text-muted">Chi nhánh không có ca đang mở.</p>
                    }
                  </vs-panel>
                </div>
                <vs-panel class="mt-4" title="Tồn kho hiện tại">
                  @if (f.stockBalances.length === 0) {
                    <vs-empty-state title="Chi nhánh chưa có tồn kho" />
                  }
                  <ul class="divide-y divide-border">
                    @for (b of f.stockBalances; track b.ingredientId) {
                      <li class="flex justify-between px-4 py-2 text-body-md">
                        <span>{{ b.ingredientName }}</span>
                        <span class="tabular-nums" [class.text-error]="b.negative">{{ quantity(b.quantity?.milli, b.baseUnit) }}</span>
                      </li>
                    }
                  </ul>
                </vs-panel>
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
  protected readonly day = computed(() => {
    const param = this.date()
    return param && DATE_PATTERN.test(param) ? param : businessDate(this.selectedBranch()?.timeZone || 'Asia/Ho_Chi_Minh')
  })
  protected readonly figures = injectQuery(() => {
    const branch = this.selectedBranch()
    return branch ? { method: ReportService.method.getDailyFigures, input: { branchId: branch.id, businessDate: this.day() } } : null
  })

  protected go(change: { branch?: string; date?: string }): void {
    const queryParams = { branch: change.branch ?? this.selectedBranch()?.code, date: change.date ?? this.day() }
    void this.router.navigate([], { queryParams, replaceUrl: true })
  }
}

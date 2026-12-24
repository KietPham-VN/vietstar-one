import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
import { Router } from '@angular/router'
import { ReportService } from '@vietstar/api-client/operations/reports'
import { P } from '../../../core/identity/permissions'
import { DEFAULT_TIME_ZONE } from '../../../core/operations/shift-time'
import { businessDate } from '../../../core/operations/values'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectQuery } from '../../../core/query/query'
import { DayPicker } from '../../../shared/ui/day-picker'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { BranchChoicePanel, combineQueries, injectBranches } from '../shared/operations-data'
import { FigureReport } from './figure-report'

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/**
 * One branch's figures for one business date (GetDailyFigures), each total with the transactions it adds up. The
 * server computes every figure; bookings, sales and collections are dated by their own events, the receivable, the
 * prepayments, the drawer and the stock are as of now. No cost or profit figure exists before costing.
 *
 * The branch and the day stay in place from the first moment; the report below them is one wait, for the branches and
 * then for the figures, with one placeholder in its own layout.
 */
@Component({
  selector: 'vs-figures-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DayPicker, PageHeader, QueryState, BranchChoicePanel, FigureReport],
  template: `
    <vs-page-header
      title="Doanh thu trong ngày"
      description="Số liệu do máy chủ tính cho một chi nhánh và một ngày kinh doanh. Chưa có giá vốn và lợi nhuận."
    />
    <div class="mb-4 flex flex-wrap items-start gap-4">
      <vs-branch-choice
        controlId="figures-branch"
        purpose="xem doanh thu"
        [choice]="choice()"
        [ready]="branchesReady()"
        (changed)="go({ branch: $event })"
      />
      @if (selectedBranch() || !branchesReady()) {
        <div class="flex items-center gap-2">
          <label for="figures-date" class="text-label-md text-muted">Ngày kinh doanh</label>
          <vs-day-picker controlId="figures-date" [day]="shownDay()" (dayChange)="go({ date: $event })" />
        </div>
      }
    </div>
    <vs-query-state [query]="loading" [loading]="placeholder" loadingLabel="Đang tải doanh thu…">
      <ng-template>
        @if (figures.data()?.figures; as f) {
          <vs-figure-report [figures]="f" [branch]="selectedBranch()" [day]="day()" />
        }
      </ng-template>
    </vs-query-state>
    <ng-template #placeholder><vs-figure-report [branch]="selectedBranch()" [day]="shownDay()" /></ng-template>
  `,
})
export class FiguresPage {
  private readonly router = inject(Router)
  /** The `branch` query parameter: a branch code. */
  readonly branch = input<string>()
  /** The `date` query parameter: a business date (`YYYY-MM-DD`). */
  readonly date = input<string>()
  protected readonly branches = injectBranches()
  protected readonly branchesReady = computed(() => this.branches.query.data() !== undefined)
  protected readonly choice = workingBranch(this.branches.branches, P.reportsSales, this.branch)
  protected readonly selectedBranch = computed(() => this.choice().branch)
  private readonly askedDay = computed(() => {
    const param = this.date()
    return param && DATE_PATTERN.test(param) ? param : ''
  })
  protected readonly day = computed(() => this.askedDay() || businessDate(this.selectedBranch()?.timeZone || DEFAULT_TIME_ZONE))
  /** Today is the branch's today: not named before the branch is known. */
  protected readonly shownDay = computed(() => (this.selectedBranch() ? this.day() : this.askedDay()))
  protected readonly figures = injectQuery(() => {
    const branch = this.selectedBranch()
    return branch ? { method: ReportService.method.getDailyFigures, input: { branchId: branch.id, businessDate: this.day() } } : null
  })
  protected readonly loading = combineQueries(this.branches.query, this.figures)

  protected go(change: { branch?: string; date?: string }): void {
    // The day can be chosen before the branches are there: the branch already asked for stays.
    const branch = change.branch ?? this.selectedBranch()?.code ?? this.branch()
    void this.router.navigate([], { queryParams: { branch, date: change.date ?? this.day() }, replaceUrl: true })
  }
}

import { ChangeDetectionStrategy, Component, computed, type ElementRef, inject, input, viewChild } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { LucidePackagePlus } from '@lucide/angular'
import { InventoryService } from '@vietstar/api-client/operations/inventory'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { P } from '../../../core/identity/permissions'
import { formatQuantity } from '../../../core/operations/values'
import { workingBranch } from '../../../core/operations/working-branch'
import { injectUrlState } from '../../../core/routing/url-state'
import { CurrentUser } from '../../../core/session/current-user'
import { injectQuery } from '../../../core/query/query'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { combineQueries, QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { type PlaceholderColumn, TablePlaceholder } from '../../../shared/ui/table-placeholder'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'
import { StockMovements } from './stock-movements'

/** The columns of the balances, with a cell's line in each. */
const PLACEHOLDER_COLUMNS: readonly PlaceholderColumn[] = [
  { title: 'Nguyên liệu', lines: ['h-control-sm w-32'] },
  { title: 'Tồn kho', lines: ['h-control-sm w-20'], end: true },
  { title: 'Ghi chú', lines: ['h-control-sm w-16'] },
  { title: '', lines: ['h-control-sm w-20'], end: true },
]

/**
 * A branch's stock: the balance of each ingredient (negative balances are shown as they are) and the movements that
 * made it. No valuation is shown: 06.1 has no costing.
 * The branch, both sections and the filters of the history are there from the start; each table fills in on its own.
 */
@Component({
  selector: 'vs-stock-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucidePackagePlus,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    PageHeader,
    Panel,
    QueryState,
    EmptyState,
    BranchChoicePanel,
    StockMovements,
    TablePlaceholder,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Tồn kho" description="Tồn kho theo đơn vị cơ bản và lịch sử nhập kho, pha chế của chi nhánh.">
      @if (canReceive() && canRecordBatch()) {
        <a vsActions nz-button routerLink="/operations/stock/coffee-batch" [queryParams]="{ branch: selectedBranch()?.code }">Ghi mẻ pha</a>
      }
      @if (canReceive()) {
        <a vsActions nz-button nzType="primary" routerLink="/operations/stock/receive" [queryParams]="{ branch: selectedBranch()?.code }"
          ><svg lucidePackagePlus class="size-4" aria-hidden="true"></svg>Nhập kho</a
        >
      } @else if (!branchesReady() && mayReceive()) {
        <span vsActions class="vs-loading-frame" aria-hidden="true"><span class="vs-skeleton block h-control w-29"></span></span>
      }
    </vs-page-header>
    <vs-branch-choice
      class="mb-4"
      controlId="stock-branch"
      purpose="xem tồn kho"
      [choice]="choice()"
      [ready]="branchesReady()"
      (changed)="choose($event)"
    />
    @if (selectedBranch() || !branchesReady()) {
      <div class="space-y-4">
        <vs-panel title="Tồn kho hiện tại">
          <vs-query-state [query]="loading" [loading]="placeholder" loadingLabel="Đang tải tồn kho…">
            <ng-template>
              <vs-table-scroll>
                <nz-table
                  #table
                  class="block min-w-110"
                  [nzData]="rows()"
                  [nzFrontPagination]="false"
                  [nzShowPagination]="false"
                  [nzNoResult]="empty"
                  nzSize="middle"
                >
                  <caption class="sr-only">
                    Tồn kho hiện tại
                  </caption>
                  <thead>
                    <tr>
                      <th>Nguyên liệu</th>
                      <th class="text-right">Tồn kho</th>
                      <th>Ghi chú</th>
                      <th><span class="sr-only">Lịch sử</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of table.data; track row.ingredientId) {
                      <tr [class.bg-primary-container]="row.ingredientId === historyOf()">
                        <td class="text-label-lg">{{ row.ingredientName }}</td>
                        <td class="text-right whitespace-nowrap tabular-nums">{{ quantity(row.quantity?.milli, row.baseUnit) }}</td>
                        <td>
                          @if (row.negative) {
                            <nz-tag nzColor="error">Âm kho</nz-tag>
                          }
                        </td>
                        <td class="text-right">
                          <button
                            nz-button
                            nzType="link"
                            nzSize="small"
                            type="button"
                            [attr.aria-label]="'Xem lịch sử kho của ' + row.ingredientName"
                            [attr.aria-pressed]="row.ingredientId === historyOf()"
                            (click)="showHistory(row.ingredientId)"
                          >
                            Xem lịch sử
                          </button>
                        </td>
                      </tr>
                    }
                  </tbody>
                </nz-table>
              </vs-table-scroll>
              <ng-template #empty><vs-empty-state title="Chi nhánh chưa có tồn kho" description="Nhập kho để bắt đầu." /></ng-template>
            </ng-template>
          </vs-query-state>
          <ng-template #placeholder><vs-table-placeholder [columns]="placeholderColumns" /></ng-template>
        </vs-panel>
        @if (historyOf() || loading.isPending()) {
          <section #history class="scroll-mt-16" aria-labelledby="movements-title">
            <h2 id="movements-title" class="mb-2 text-headline-sm text-foreground">Lịch sử kho</h2>
            <vs-stock-movements
              [branchId]="selectedBranch()?.id ?? ''"
              [branchCode]="selectedBranch()?.code ?? ''"
              [balances]="rows()"
              [ingredientId]="historyOf()"
              (ingredientChange)="url.go({ ingredient: $event })"
              (retry)="loading.refetch()"
            />
          </section>
        }
      </div>
    }
  `,
})
export class StockPage {
  private readonly router = inject(Router)
  protected readonly quantity = formatQuantity
  /** The `branch` query parameter: a branch code. */
  readonly branch = input<string>()
  protected readonly branches = injectBranches()
  private readonly currentUser = inject(CurrentUser)
  protected readonly branchesReady = computed(() => this.branches.query.data() !== undefined)
  protected readonly choice = workingBranch(this.branches.branches, P.stockRead, this.branch)
  protected readonly selectedBranch = computed(() => this.choice().branch)
  protected readonly canReceive = computed(() => {
    const branch = this.selectedBranch()
    return !!branch?.active && this.currentUser.canAt(P.stockReceive, branch.id)
  })
  protected readonly canRecordBatch = computed(() => this.currentUser.can(P.ingredientsRead))
  /** Whether "Nhập kho" may appear once the branch is known; its place is kept until then. */
  protected readonly mayReceive = computed(() => this.currentUser.can(P.stockReceive))
  protected readonly balances = injectQuery(() => {
    const branch = this.selectedBranch()
    return branch ? { method: InventoryService.method.listStockBalances, input: { branchId: branch.id } } : null
  })
  /** The balances wait for the branches. */
  protected readonly loading = combineQueries(this.branches.query, this.balances)
  protected readonly placeholderColumns = PLACEHOLDER_COLUMNS
  protected readonly rows = computed(() =>
    (this.balances.data()?.balances ?? []).toSorted((a, b) => a.ingredientName.localeCompare(b.ingredientName, 'vi')),
  )
  /** The ingredient whose movements are listed (ListStockMovements is per ingredient): the one chosen, else the first. */
  protected readonly url = injectUrlState()
  protected readonly historyOf = computed(() => {
    const rows = this.rows()
    return rows.find((row) => row.ingredientId === this.url.param('ingredient'))?.ingredientId ?? rows[0]?.ingredientId ?? ''
  })

  private readonly history = viewChild<ElementRef<HTMLElement>>('history')

  /** Lists an ingredient's movements and, unless they are on screen already, brings the page to them. */
  protected showHistory(ingredient: string): void {
    this.url.go({ ingredient })
    const history = this.history()?.nativeElement
    if (history && history.getBoundingClientRect().bottom > window.innerHeight) history.scrollIntoView()
  }

  protected choose(code: string): void {
    void this.router.navigate([], { queryParams: { branch: code }, replaceUrl: true })
  }
}

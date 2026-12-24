import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core'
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
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { BranchChoicePanel, injectBranches } from '../shared/operations-data'
import { StockMovements } from './stock-movements'

/**
 * A branch's stock: the balance of each ingredient (negative balances are shown as they are) and the movements that
 * made it. No valuation is shown: 06.1 has no costing.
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
  ],
  template: `
    <vs-page-header title="Tồn kho" description="Tồn kho theo đơn vị cơ bản và lịch sử nhập kho, pha chế của chi nhánh.">
      @if (canReceive()) {
        <a vsActions nz-button nzType="primary" routerLink="/operations/stock/receive" [queryParams]="{ branch: selectedBranch()?.code }"
          ><svg lucidePackagePlus class="size-4" aria-hidden="true"></svg>Nhập kho</a
        >
      }
    </vs-page-header>
    <vs-query-state [query]="branches.query">
      <ng-template>
        <vs-branch-choice class="mb-4" controlId="stock-branch" purpose="xem tồn kho" [choice]="choice()" (changed)="choose($event)" />
        @if (selectedBranch(); as current) {
          <div class="space-y-4">
            <vs-panel title="Tồn kho hiện tại">
              <vs-query-state [query]="balances" [skeleton]="{ columns: 3 }">
                <ng-template>
                  <nz-table
                    #table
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
                        <tr>
                          <td class="text-label-lg">{{ row.ingredientName }}</td>
                          <td class="text-right tabular-nums">{{ quantity(row.quantity?.milli, row.baseUnit) }}</td>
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
                              (click)="url.go({ ingredient: row.ingredientId })"
                            >
                              Xem lịch sử
                            </button>
                          </td>
                        </tr>
                      }
                    </tbody>
                  </nz-table>
                  <ng-template #empty><vs-empty-state title="Chi nhánh chưa có tồn kho" description="Nhập kho để bắt đầu." /></ng-template>
                </ng-template>
              </vs-query-state>
            </vs-panel>
            @if (historyOf(); as ingredientId) {
              <section aria-labelledby="movements-title">
                <h2 id="movements-title" class="mb-2 text-headline-sm text-foreground">Lịch sử kho</h2>
                <vs-stock-movements
                  [branchId]="current.id"
                  [branchCode]="current.code"
                  [balances]="rows()"
                  [ingredientId]="ingredientId"
                  (ingredientChange)="url.go({ ingredient: $event })"
                />
              </section>
            }
          </div>
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class StockPage {
  private readonly router = inject(Router)
  protected readonly quantity = formatQuantity
  /** The `branch` query parameter: a branch code. */
  readonly branch = input<string>()
  protected readonly branches = injectBranches()
  private readonly currentUser = inject(CurrentUser)
  protected readonly choice = workingBranch(this.branches.branches, P.stockRead, this.branch)
  protected readonly selectedBranch = computed(() => this.choice().branch)
  protected readonly canReceive = computed(() => {
    const branch = this.selectedBranch()
    return !!branch?.active && this.currentUser.canAt(P.stockReceive, branch.id)
  })
  protected readonly balances = injectQuery(() => {
    const branch = this.selectedBranch()
    return branch ? { method: InventoryService.method.listStockBalances, input: { branchId: branch.id } } : null
  })
  protected readonly rows = computed(() =>
    (this.balances.data()?.balances ?? []).toSorted((a, b) => a.ingredientName.localeCompare(b.ingredientName, 'vi')),
  )
  /** The ingredient whose movements are listed (ListStockMovements is per ingredient): the one chosen, else the first. */
  protected readonly url = injectUrlState()
  protected readonly historyOf = computed(() => {
    const rows = this.rows()
    return rows.find((row) => row.ingredientId === this.url.param('ingredient'))?.ingredientId ?? rows[0]?.ingredientId ?? ''
  })

  protected choose(code: string): void {
    void this.router.navigate([], { queryParams: { branch: code }, replaceUrl: true })
  }
}

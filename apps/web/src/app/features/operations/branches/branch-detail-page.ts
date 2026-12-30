import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideStore } from '@lucide/angular'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzMessageService } from 'ng-zorro-antd/message'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { fingerprintOf, IdempotencyKey } from '../../../core/forms/idempotency'
import { P, type PermissionCode } from '../../../core/identity/permissions'
import { formatVnd } from '../../../core/operations/values'
import { injectMutation, injectQuery } from '../../../core/query/query'
import { QueryClient } from '../../../core/query/query-client'
import { showRecordName } from '../../../core/routing/record-name'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { BackLink } from '../../../shared/ui/back-link'
import { PageHeader, Panel } from '../../../shared/ui/page-header'
import { PanelPlaceholder } from '../../../shared/ui/panel-placeholder'
import { combineQueries, QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { injectBranches, injectRecipes } from '../shared/operations-data'
import { BranchSettings } from './branch-settings'
import { BranchTables } from './branch-tables'

/** One company item at the branch: sold there, ready to list, or which size still lacks a recipe. */
interface ItemRow {
  id: string
  name: string
  category: string
  sizes: string
  sold: boolean
  /** The first size without a recipe, when the recipes are known. */
  missing?: { variantId: string; name: string }
}

/** A branch's details and its menu: every company item, sold here or not, and listing one (ListBranchMenuItem). */
@Component({
  selector: 'vs-branch-detail-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LucideStore,
    NzButtonModule,
    NzTableModule,
    NzTagModule,
    ErrorAlert,
    BackLink,
    PageHeader,
    Panel,
    PanelPlaceholder,
    QueryState,
    EmptyState,
    BranchSettings,
    BranchTables,
    TableScroll,
  ],
  template: `
    <vs-back-link to="/operations/branches" label="Chi nhánh" />
    @if (branch(); as branch) {
      <vs-page-header [title]="branch.name" [description]="branch.address">
        <code vsMeta class="rounded-xs border border-border px-1.5 font-mono text-mono-sm text-muted">{{ branch.code }}</code>
        <nz-tag vsMeta [nzColor]="branch.active ? 'success' : 'default'">{{ branch.active ? 'Đang hoạt động' : 'Ngừng hoạt động' }}</nz-tag>
        @if (canSell()) {
          <a vsActions nz-button [routerLink]="['/pos', branch.code]"
            ><svg lucideStore class="size-4" aria-hidden="true"></svg>Mở POS của chi nhánh</a
          >
        }
      </vs-page-header>
    } @else {
      <vs-page-header title="Chi tiết chi nhánh" />
    }
    <vs-query-state [query]="branches.query" [loading]="shape" loadingLabel="Đang tải chi nhánh…">
      <ng-template>
        @if (branch(); as branch) {
          @if (canManage()) {
            <vs-branch-settings class="mb-4" [branch]="branch" />
          }
          @if (canReadMenu()) {
            <vs-panel
              title="Thực đơn tại chi nhánh"
              description="Món chỉ bán được tại chi nhánh khi mọi cỡ của món đã có công thức. Giá bán là giá riêng của chi nhánh nếu có, nếu không là giá mặc định."
            >
              <a vsActions nz-button nzSize="small" [routerLink]="['/operations/branches', branch.code, 'menu']">Giá và món hết hàng</a>
              @if (list.error()) {
                <vs-error-alert class="block px-4 pt-3" [error]="list.error()" [overrides]="listOverrides" />
              }
              <vs-query-state [query]="menu" [skeleton]="{ columns: 4 }">
                <ng-template>
                  <vs-table-scroll>
                    <nz-table
                      #table
                      class="block min-w-180"
                      [nzData]="rows()"
                      [nzFrontPagination]="false"
                      [nzShowPagination]="false"
                      [nzNoResult]="empty"
                      nzSize="middle"
                    >
                      <caption class="sr-only">
                        Thực đơn tại chi nhánh
                      </caption>
                      <thead>
                        <tr>
                          <th>Món</th>
                          <th>Danh mục</th>
                          <th>Cỡ và giá mặc định (VND)</th>
                          <th>Tại chi nhánh</th>
                        </tr>
                      </thead>
                      <tbody>
                        @for (row of table.data; track row.id) {
                          <tr>
                            <td class="text-label-lg">{{ row.name }}</td>
                            <td>{{ row.category }}</td>
                            <td class="tabular-nums">{{ row.sizes }}</td>
                            <td>
                              @if (row.sold) {
                                <nz-tag nzColor="success">Đang bán</nz-tag>
                              } @else {
                                <div class="flex flex-wrap items-center gap-2">
                                  <nz-tag>Chưa bán</nz-tag>
                                  @if (canList()) {
                                    <button
                                      nz-button
                                      nzSize="small"
                                      type="button"
                                      [disabled]="!!row.missing || (pending() !== null && pending() !== row.id)"
                                      [nzLoading]="pending() === row.id"
                                      (click)="listItem(branch.id, row.id)"
                                    >
                                      Bán tại chi nhánh
                                    </button>
                                  }
                                  @if (row.missing; as missing) {
                                    <span class="text-body-sm text-muted">
                                      {{ missing.name ? 'Cỡ ' + missing.name : 'Món' }} chưa có công thức.
                                      <a class="text-primary underline" [routerLink]="['/operations/recipes', missing.variantId]"
                                        >Ban hành công thức</a
                                      >
                                    </span>
                                  }
                                </div>
                              }
                            </td>
                          </tr>
                        }
                      </tbody>
                    </nz-table>
                  </vs-table-scroll>
                  <ng-template #empty
                    ><vs-empty-state title="Thực đơn chung chưa có món nào" description="Thêm món tại trang Thực đơn trước."
                  /></ng-template>
                </ng-template>
              </vs-query-state>
            </vs-panel>
          }
          @if (canReadTables()) {
            <vs-branch-tables class="mt-4 block" [branch]="branch" />
          }
        } @else {
          <vs-empty-state title="Không tìm thấy chi nhánh" description="Chi nhánh này không tồn tại hoặc bạn không có quyền xem." />
        }
      </ng-template>
    </vs-query-state>
    <ng-template #shape>
      <div class="space-y-4">
        @if (canManage()) {
          <div class="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
            <vs-panel-placeholder layout="sm:grid-cols-2" />
            <vs-panel-placeholder [fields]="1" />
          </div>
        }
        <vs-panel-placeholder [columns]="4" />
      </div>
    </ng-template>
  `,
})
export class BranchDetailPage {
  private readonly queryClient = inject(QueryClient)
  private readonly currentUser = inject(CurrentUser)
  private readonly notify = inject(NzMessageService)
  private readonly idempotency = new IdempotencyKey()
  readonly code = input.required<string>()

  protected readonly branches = injectBranches()
  protected readonly branch = computed(() => this.branches.branches().find((branch) => branch.code === this.code()))
  private readonly company = injectQuery(() => (this.canReadMenu() ? { method: MenuService.method.getMenu, input: {} } : null))
  private readonly branchMenu = injectQuery(() => {
    const branch = this.branch()
    return branch && this.canReadMenu() ? { method: MenuService.method.getBranchMenu, input: { branchId: branch.id } } : null
  })
  private readonly variantIds = computed(() => (this.company.data()?.items ?? []).flatMap((item) => item.variants.map((v) => v.id)))
  private readonly recipes = injectRecipes(this.variantIds)
  protected readonly list = injectMutation(MenuService.method.listBranchMenuItem)
  protected readonly pending = signal<string | null>(null)
  protected readonly listOverrides = {
    [Code.FailedPrecondition]: 'Mỗi cỡ của món cần có công thức trước khi bán tại chi nhánh.',
    [Code.AlreadyExists]: 'Món này đã có trong thực đơn của chi nhánh.',
  }
  /** Per-branch checks (ADR 0014): what the user holds at this branch, not anywhere. */
  protected readonly canList = computed(() => this.holdsHere(P.branchMenuManage))
  protected readonly canSell = computed(() => !!this.branch()?.active && this.holdsHere(P.ordersCreate))
  protected readonly canReadMenu = computed(() => this.holdsHere(P.menuRead))
  protected readonly canReadTables = computed(() => this.holdsHere(P.branchesRead))
  /** Company-wide: held at Global only. */
  protected readonly canManage = computed(() => this.currentUser.can(P.branchesManage))

  /** Both menus must load; the recipes only decide whether "Bán tại chi nhánh" is offered. */
  protected readonly menu = combineQueries(this.company, this.branchMenu)

  protected readonly rows = computed<ItemRow[]>(() => {
    const company = this.company.data()
    const sold = new Set((this.branchMenu.data()?.menu?.categories ?? []).flatMap((category) => category.items.map((item) => item.itemId)))
    const recipes = this.recipes.hasValue() ? this.recipes.value() : undefined
    const categories = new Map((company?.categories ?? []).map((category) => [category.id, category.name]))
    return (company?.items ?? [])
      .filter((item) => item.active)
      .map((item) => {
        const missing = recipes ? item.variants.find((variant) => variant.active && recipes.get(variant.id) === null) : undefined
        return {
          id: item.id,
          name: item.name,
          category: categories.get(item.categoryId) ?? '',
          sizes: item.variants.map((v) => (v.name ? `${v.name} ${formatVnd(v.priceVnd)}` : formatVnd(v.priceVnd))).join(' · '),
          sold: sold.has(item.id),
          missing: missing ? { variantId: missing.id, name: missing.name } : undefined,
        }
      })
  })

  constructor() {
    showRecordName(() => this.branch()?.name)
  }

  private holdsHere(code: PermissionCode): boolean {
    const branch = this.branch()
    return !!branch && this.currentUser.canAt(code, branch.id)
  }

  protected async listItem(branchId: string, itemId: string): Promise<void> {
    if (this.pending() !== null) return
    this.pending.set(itemId)
    const input = { branchId, itemId }
    try {
      await this.idempotency.run(fingerprintOf(input), (idempotencyKey) => this.list.mutate({ ...input, idempotencyKey }))
      this.queryClient.invalidate(MenuService)
      this.notify.success('Đã đưa món lên thực đơn chi nhánh.')
    } catch {
      // The error alert shows the server's answer.
    } finally {
      this.pending.set(null)
    }
  }
}

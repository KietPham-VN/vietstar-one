import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { type GetMenuResponse, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { P, type PermissionCode } from '../../../core/identity/permissions'
import { formatVnd } from '../../../core/operations/values'
import { injectQuery } from '../../../core/query/query'
import { CurrentUser } from '../../../core/session/current-user'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmTarget, ConfirmDialog } from '../../../shared/ui/confirm-dialog'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState, PermissionDeniedState } from '../../../shared/ui/states'
import { BranchModifiersPanel, SoldOutTag } from '../menu/branch-modifiers-panel'
import { BranchPriceDialog, injectBranchPriceCommand, type PriceTarget } from '../menu/branch-price-dialog'
import { injectMenuCommand } from '../menu/menu-command'
import { MenuStatus } from '../menu/status-toggle'
import { injectBranches } from '../shared/operations-data'

/** A size of a listed item at the branch: its default price, the branch's own and the price in force. */
interface SizeRow {
  id: string
  name: string
  active: boolean
  defaultVnd: bigint
  branchVnd?: bigint
  effectiveVnd: bigint
}

/** An item listed at the branch. */
interface ListedRow {
  id: string
  name: string
  category: string
  /** Stopped in the company menu: not sold anywhere, whatever the branch marks. */
  active: boolean
  soldOut: boolean
  sizes: SizeRow[]
}

/** The listed items of a branch with their sizes and prices in force (the branch's price, otherwise the default). */
export function listedRows(
  menu: Pick<GetMenuResponse, 'categories' | 'items'> | undefined,
  settings: { items: readonly { itemId: string; soldOut: boolean }[]; prices: readonly { variantId: string; priceVnd: bigint }[] },
): ListedRow[] {
  const items = new Map((menu?.items ?? []).map((item) => [item.id, item]))
  const categories = new Map((menu?.categories ?? []).map((category) => [category.id, category.name]))
  const prices = new Map(settings.prices.map((price) => [price.variantId, price.priceVnd]))
  return settings.items.flatMap((listing) => {
    const item = items.get(listing.itemId)
    if (!item) return []
    const sizes = item.variants.map((variant) => {
      const branchVnd = prices.get(variant.id)
      return {
        id: variant.id,
        name: variant.name,
        active: variant.active,
        defaultVnd: variant.priceVnd,
        branchVnd,
        effectiveVnd: branchVnd ?? variant.priceVnd,
      }
    })
    return [
      {
        id: item.id,
        name: item.name,
        category: categories.get(item.categoryId) ?? '',
        active: item.active,
        soldOut: listing.soldOut,
        sizes,
      },
    ]
  })
}

/**
 * A branch's own menu values (US-POS-009, 010): the items it sells with the price in force per size, its own prices
 * (SetBranchVariantPrice), sold-out marks on items and modifiers, and unlisting an item (UnlistBranchMenuItem).
 * Reading needs `operations.menu.read` at the branch; changes need `operations.branch_menu.manage` there.
 */
@Component({
  selector: 'vs-branch-menu-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    NzButtonModule,
    NzTableModule,
    ErrorAlert,
    ConfirmDialog,
    PageHeader,
    QueryState,
    EmptyState,
    PermissionDeniedState,
    BranchModifiersPanel,
    BranchPriceDialog,
    MenuStatus,
    SoldOutTag,
  ],
  template: `
    <vs-query-state [query]="branches.query">
      <ng-template>
        @if (!branch()) {
          <vs-empty-state title="Không tìm thấy chi nhánh" description="Chi nhánh này không tồn tại hoặc bạn không có quyền xem." />
        } @else if (!canRead()) {
          <vs-permission-denied-state [code]="P.menuRead" />
        } @else {
          <vs-page-header
            [title]="'Thực đơn chi nhánh ' + branch()?.code"
            description="Giá bán là giá riêng của chi nhánh nếu có, nếu không là giá mặc định. Món hết hàng vẫn hiện tại POS nhưng không thêm được vào đơn."
          >
            <a vsActions nz-button [routerLink]="['/operations/branches', code()]">Về chi nhánh</a>
          </vs-page-header>
          <div class="space-y-4">
            <vs-query-state [query]="loading" [skeleton]="{ columns: 5 }">
              <ng-template>
                <section class="overflow-hidden rounded-md border border-border bg-surface" aria-labelledby="branch-menu-items">
                  <h2 id="branch-menu-items" class="border-b border-border px-4 py-3 text-headline-sm text-foreground">Món đang bán</h2>
                  @if (itemError()) {
                    <vs-error-alert class="block px-4 pt-3" [error]="itemError()" />
                  }
                  <nz-table
                    #table
                    [nzData]="rows()"
                    [nzFrontPagination]="false"
                    [nzShowPagination]="false"
                    [nzNoResult]="none"
                    nzSize="middle"
                  >
                    <caption class="sr-only">
                      Món đang bán tại chi nhánh
                    </caption>
                    <thead>
                      <tr>
                        <th>Món</th>
                        <th>Cỡ</th>
                        <th class="text-right">Giá mặc định (VND)</th>
                        <th class="text-right">Giá bán (VND)</th>
                        <th>Tại chi nhánh</th>
                      </tr>
                    </thead>
                    <tbody>
                      @for (row of table.data; track row.id) {
                        @for (size of row.sizes; track size.id; let first = $first) {
                          <tr>
                            <td>
                              @if (first) {
                                <p class="text-label-lg">{{ row.name }}</p>
                                <p class="text-body-sm text-muted">{{ row.category }}</p>
                              }
                            </td>
                            <td>
                              {{ size.name || 'Một cỡ' }}
                              @if (!size.active) {
                                <vs-menu-status [active]="false" />
                              }
                            </td>
                            <td class="text-right tabular-nums">{{ vnd(size.defaultVnd) }}</td>
                            <td class="text-right tabular-nums">
                              {{ vnd(size.effectiveVnd) }}
                              <span class="block text-body-sm text-muted">{{
                                size.branchVnd === undefined ? 'Giá mặc định' : 'Giá chi nhánh'
                              }}</span>
                              @if (canManage()) {
                                <button
                                  nz-button
                                  nzType="link"
                                  nzSize="small"
                                  type="button"
                                  (click)="priceTarget.set(target(row.name, size))"
                                >
                                  Đặt giá<span class="sr-only"> {{ row.name }} {{ size.name }}</span>
                                </button>
                              }
                            </td>
                            <td>
                              @if (first) {
                                <div class="flex flex-wrap items-center gap-2">
                                  @if (row.active) {
                                    <vs-sold-out-tag [soldOut]="row.soldOut" />
                                  } @else {
                                    <vs-menu-status [active]="false" />
                                  }
                                  @if (canManage()) {
                                    <button
                                      nz-button
                                      nzSize="small"
                                      type="button"
                                      [disabled]="pending() !== null && pending() !== row.id"
                                      [nzLoading]="pending() === row.id"
                                      (click)="markSoldOut(row.id, !row.soldOut)"
                                    >
                                      {{ row.soldOut ? 'Có hàng lại' : 'Báo hết hàng' }}<span class="sr-only">: {{ row.name }}</span>
                                    </button>
                                    <button nz-button nzSize="small" nzDanger type="button" (click)="unlisting.open(row)">
                                      Ngừng bán tại chi nhánh<span class="sr-only">: {{ row.name }}</span>
                                    </button>
                                  }
                                </div>
                              }
                            </td>
                          </tr>
                        }
                      }
                    </tbody>
                  </nz-table>
                  <ng-template #none>
                    <vs-empty-state title="Chi nhánh chưa bán món nào" description="Đưa món lên thực đơn chi nhánh tại trang Chi nhánh." />
                  </ng-template>
                </section>
                <vs-branch-modifiers-panel
                  [branchId]="branchId()"
                  [groups]="modifierGroups()"
                  [soldOutIds]="soldOutModifiers()"
                  [canManage]="canManage()"
                />
              </ng-template>
            </vs-query-state>
          </div>
          <vs-branch-price-dialog [target]="priceTarget()" [command]="price" (closed)="priceTarget.set(undefined)" />
          @if (unlisting.target(); as row) {
            <vs-confirm-dialog
              [open]="true"
              [title]="'Ngừng bán ' + row.name + ' tại chi nhánh?'"
              description="Món rời khỏi POS của chi nhánh. Giá riêng của chi nhánh được giữ và áp dụng lại khi bán lại món."
              confirmLabel="Ngừng bán"
              [destructive]="true"
              [pending]="unlist.mutation.isPending()"
              [error]="unlist.mutation.error()"
              (confirm)="confirmUnlist(row.id)"
              (closed)="unlisting.close(); unlist.mutation.reset()"
            />
          }
        }
      </ng-template>
    </vs-query-state>
  `,
})
export class BranchMenuPage {
  private readonly currentUser = inject(CurrentUser)
  readonly code = input.required<string>()
  protected readonly P = P
  protected readonly vnd = formatVnd
  protected readonly branches = injectBranches()
  protected readonly branch = computed(() => this.branches.branches().find((branch) => branch.code === this.code()))
  protected readonly branchId = computed(() => this.branch()?.id ?? '')
  /** Per-branch checks (ADR 0014): what the user holds at this branch. */
  protected readonly canRead = computed(() => this.holdsHere(P.menuRead))
  protected readonly canManage = computed(() => this.holdsHere(P.branchMenuManage))

  private readonly company = injectQuery(() => (this.canRead() ? { method: MenuService.method.getMenu, input: {} } : null))
  private readonly settings = injectQuery(() =>
    this.canRead() ? { method: MenuService.method.getBranchMenuSettings, input: { branchId: this.branchId() } } : null,
  )
  protected readonly loading = {
    isPending: computed(() => this.company.isPending() || this.settings.isPending()),
    isError: computed(() => this.company.isError() || this.settings.isError()),
    error: computed(() => this.company.error() ?? this.settings.error()),
    refetch: () => {
      this.company.refetch()
      this.settings.refetch()
    },
  }
  private readonly values = computed(() => this.settings.data()?.settings ?? { items: [], prices: [], soldOutModifierIds: [] })
  protected readonly rows = computed(() => listedRows(this.company.data(), this.values()))
  protected readonly soldOutModifiers = computed(() => this.values().soldOutModifierIds)
  /** The active groups offered with the listed items. */
  protected readonly modifierGroups = computed(() => {
    const listed = new Set(this.rows().map((row) => row.id))
    const used = new Set((this.company.data()?.items ?? []).filter((item) => listed.has(item.id)).flatMap((item) => item.modifierGroupIds))
    return (this.company.data()?.modifierGroups ?? []).filter((group) => group.active && used.has(group.id))
  })

  protected readonly price = injectBranchPriceCommand()
  protected readonly priceTarget = signal<PriceTarget | undefined>(undefined)
  private readonly soldOut = injectMenuCommand(MenuService.method.setBranchItemSoldOut)
  protected readonly unlist = injectMenuCommand(MenuService.method.unlistBranchMenuItem)
  protected readonly unlisting = new ConfirmTarget<ListedRow>()
  protected readonly pending = signal<string | null>(null)
  protected readonly itemError = computed(() => this.soldOut.mutation.error())

  private holdsHere(code: PermissionCode): boolean {
    const branch = this.branch()
    return !!branch && this.currentUser.canAt(code, branch.id)
  }

  protected target(item: string, size: SizeRow): PriceTarget {
    return {
      branchId: this.branchId(),
      variantId: size.id,
      label: size.name ? `${item} · ${size.name}` : item,
      defaultVnd: size.defaultVnd,
      branchVnd: size.branchVnd,
    }
  }

  protected async markSoldOut(itemId: string, soldOut: boolean): Promise<void> {
    if (this.pending() !== null) return
    this.pending.set(itemId)
    try {
      const done = soldOut ? 'Đã báo hết hàng.' : 'Món đã có hàng lại.'
      await this.soldOut.run({ branchId: this.branchId(), itemId, soldOut }, done)
    } finally {
      this.pending.set(null)
    }
  }

  protected async confirmUnlist(itemId: string): Promise<void> {
    if (await this.unlist.run({ branchId: this.branchId(), itemId }, 'Đã ngừng bán món tại chi nhánh.')) {
      this.unlisting.close()
      this.unlist.mutation.reset()
    }
  }
}

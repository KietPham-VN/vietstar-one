import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { type BranchMenuListing, type BranchMenuListingSize, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { formatVnd } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { SoldOutTag } from '../menu/branch-modifiers-panel'
import { BranchPriceDialog, injectBranchPriceCommand, type PriceTarget } from '../menu/branch-price-dialog'
import { injectMenuCommand } from '../menu/menu-command'
import { MenuStatus } from '../menu/status-toggle'

/** The price dialog's target for a size of an item listed at `branchId`. */
export function priceTarget(branchId: string, item: string, size: BranchMenuListingSize): PriceTarget {
  return {
    branchId,
    variantId: size.variantId,
    label: size.name ? `${item} · ${size.name}` : item,
    defaultVnd: size.defaultPriceVnd,
    branchVnd: size.branchPriceVnd,
  }
}

/**
 * The items a branch sells (ListBranchMenuItems) by name, a page of whole items at a time. Each item is a header row
 * with what applies to all its sizes, the sold-out mark (SetBranchItemSoldOut) and unlisting (UnlistBranchMenuItem),
 * then a row per size with its default price, the price in force and the branch's own price (SetBranchVariantPrice).
 * Every command invalidates the menu, which reloads the list up to the page shown.
 */
@Component({
  selector: 'vs-branch-menu-items',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NzButtonModule,
    NzTableModule,
    ErrorAlert,
    ConfirmDialog,
    CursorFooter,
    QueryState,
    EmptyState,
    TableScroll,
    BranchPriceDialog,
    MenuStatus,
    SoldOutTag,
  ],
  template: `
    <section class="overflow-hidden rounded-md border border-border bg-surface" aria-labelledby="branch-menu-items">
      <div class="space-y-0.5 border-b border-border px-4 py-3">
        <h2 id="branch-menu-items" class="text-headline-sm text-foreground">Món đang bán</h2>
        @if (canManage()) {
          <p class="m-0 text-body-sm text-muted">
            Báo hết hàng là tạm thời: món vẫn hiện tại POS nhưng không thêm được vào đơn. Ngừng bán đưa món ra khỏi POS của chi nhánh.
          </p>
        }
      </div>
      @if (itemError()) {
        <vs-error-alert class="block px-4 pt-3" [error]="itemError()" />
      }
      <vs-query-state [query]="pages" [compact]="true" [skeleton]="{ columns: 4 }">
        <ng-template>
          <vs-table-scroll>
            <nz-table
              #table
              class="block min-w-160"
              [nzData]="items()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="none"
              nzSize="middle"
              nzTableLayout="fixed"
            >
              <caption class="sr-only">
                Món đang bán tại chi nhánh
              </caption>
              <thead>
                <tr>
                  <th nzWidth="30%">Cỡ</th>
                  <th nzWidth="22%" class="text-right">Giá mặc định (VND)</th>
                  <th nzWidth="30%" class="text-right">Giá đang áp dụng (VND)</th>
                  <th nzWidth="18%"><span class="sr-only">Thao tác theo cỡ</span></th>
                </tr>
              </thead>
              <tbody>
                @for (row of table.data; track row.itemId) {
                  <!-- The item: what is here applies to every size below it. -->
                  <tr>
                    <td colspan="4" class="bg-surface-subtle">
                      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                          <div class="min-w-0">
                            <h3 class="m-0 text-label-lg break-words text-foreground">{{ row.name }}</h3>
                            <p class="m-0 text-body-sm text-muted">{{ row.categoryName }}</p>
                          </div>
                          @if (row.active) {
                            <vs-sold-out-tag [soldOut]="row.soldOut" />
                          } @else {
                            <vs-menu-status [active]="false" />
                          }
                        </div>
                        @if (canManage()) {
                          <div
                            class="flex flex-wrap items-center gap-2"
                            role="group"
                            [attr.aria-label]="'Áp dụng cho mọi cỡ của ' + row.name"
                          >
                            <span class="text-body-sm text-muted">Áp dụng cho mọi cỡ</span>
                            <button
                              nz-button
                              nzSize="small"
                              type="button"
                              [disabled]="pending() !== null && pending() !== row.itemId"
                              [nzLoading]="pending() === row.itemId"
                              (click)="markSoldOut(row.itemId, !row.soldOut)"
                            >
                              {{ row.soldOut ? 'Có hàng lại' : 'Báo hết hàng' }}<span class="sr-only"> {{ row.name }}</span>
                            </button>
                            <span class="mx-1 h-5 w-px bg-border-strong" aria-hidden="true"></span>
                            <button nz-button nzSize="small" nzDanger type="button" (click)="unlisting.open(row)">
                              Ngừng bán tại chi nhánh<span class="sr-only"> {{ row.name }}</span>
                            </button>
                          </div>
                        }
                      </div>
                    </td>
                  </tr>
                  @for (size of row.sizes; track size.variantId) {
                    <tr>
                      <td>
                        <span class="sr-only">{{ row.name }}, cỡ: </span>{{ size.name || 'Một cỡ' }}
                        @if (!size.active) {
                          <vs-menu-status [active]="false" />
                        }
                      </td>
                      <td class="text-right tabular-nums">{{ vnd(size.defaultPriceVnd) }}</td>
                      <td class="text-right tabular-nums">
                        {{ vnd(size.branchPriceVnd ?? size.defaultPriceVnd) }}
                        <span class="block text-body-sm text-muted">{{
                          size.branchPriceVnd === undefined ? 'Theo giá mặc định' : 'Giá riêng của chi nhánh'
                        }}</span>
                      </td>
                      <td class="text-right">
                        @if (canManage()) {
                          <button nz-button nzType="link" nzSize="small" type="button" (click)="target.set(price(row.name, size))">
                            Đặt giá<span class="sr-only"> {{ row.name }} {{ size.name }}</span>
                          </button>
                        }
                      </td>
                    </tr>
                  }
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #none>
            <vs-empty-state title="Chi nhánh chưa bán món nào" description="Đưa món lên thực đơn chi nhánh tại trang Chi nhánh." />
          </ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="items().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </ng-template>
      </vs-query-state>
    </section>
    <vs-branch-price-dialog [target]="target()" [command]="priceCommand" (closed)="target.set(undefined)" />
    @if (unlisting.target(); as row) {
      <vs-confirm-dialog
        [open]="true"
        [title]="'Ngừng bán ' + row.name + ' tại chi nhánh?'"
        description="Món rời khỏi POS của chi nhánh. Giá riêng của chi nhánh được giữ và áp dụng lại khi bán lại món."
        confirmLabel="Ngừng bán"
        [destructive]="true"
        [pending]="unlist.mutation.isPending()"
        [error]="unlist.mutation.error()"
        (confirm)="confirmUnlist(row.itemId)"
        (closed)="unlisting.close(); unlist.mutation.reset()"
      />
    }
  `,
})
export class BranchMenuItems {
  readonly branchId = input.required<string>()
  readonly canManage = input(false)
  protected readonly vnd = formatVnd
  protected readonly pageSize = signal(25)
  protected readonly pages = injectCursorPages(() => ({
    method: MenuService.method.listBranchMenuItems,
    input: (pageToken) => ({ branchId: this.branchId(), pageSize: this.pageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly items = computed(() => this.pages.page()?.items ?? [])

  protected readonly priceCommand = injectBranchPriceCommand()
  protected readonly target = signal<PriceTarget | undefined>(undefined)
  private readonly soldOut = injectMenuCommand(MenuService.method.setBranchItemSoldOut)
  protected readonly unlist = injectMenuCommand(MenuService.method.unlistBranchMenuItem)
  protected readonly unlisting = new ConfirmTarget<BranchMenuListing>()
  protected readonly pending = signal<string | null>(null)
  protected readonly itemError = computed(() => this.soldOut.mutation.error())

  protected price(item: string, size: BranchMenuListingSize): PriceTarget {
    return priceTarget(this.branchId(), item, size)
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

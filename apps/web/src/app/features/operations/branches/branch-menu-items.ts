import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { type BranchMenuListing, type BranchMenuListingSize, MenuService } from '@vietstar/api-client/operations/menu'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzTableModule } from 'ng-zorro-antd/table'
import { formatVnd } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/query'
import { ErrorAlert } from '../../../shared/ui/alerts'
import { ConfirmDialog, ConfirmTarget } from '../../../shared/ui/confirm-dialog'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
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
 * The items a branch sells (ListBranchMenuItems) by name, a page at a time: the price in force per size (the branch's
 * own, otherwise the default), its own prices (SetBranchVariantPrice), the sold-out mark of each item and unlisting
 * (UnlistBranchMenuItem). Every command invalidates the menu, which reloads the list from its first page.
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
    BranchPriceDialog,
    MenuStatus,
    SoldOutTag,
  ],
  template: `
    <section class="overflow-hidden rounded-md border border-border bg-surface" aria-labelledby="branch-menu-items">
      <h2 id="branch-menu-items" class="border-b border-border px-4 py-3 text-headline-sm text-foreground">Món đang bán</h2>
      @if (itemError()) {
        <vs-error-alert class="block px-4 pt-3" [error]="itemError()" />
      }
      <vs-query-state [query]="pages" [compact]="true" [skeleton]="{ columns: 5 }">
        <ng-template>
          <nz-table #table [nzData]="items()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="none" nzSize="middle">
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
              @for (row of table.data; track row.itemId) {
                @for (size of row.sizes; track size.variantId; let first = $first) {
                  <tr>
                    <td>
                      @if (first) {
                        <p class="text-label-lg">{{ row.name }}</p>
                        <p class="text-body-sm text-muted">{{ row.categoryName }}</p>
                      }
                    </td>
                    <td>
                      {{ size.name || 'Một cỡ' }}
                      @if (!size.active) {
                        <vs-menu-status [active]="false" />
                      }
                    </td>
                    <td class="text-right tabular-nums">{{ vnd(size.defaultPriceVnd) }}</td>
                    <td class="text-right tabular-nums">
                      {{ vnd(size.branchPriceVnd ?? size.defaultPriceVnd) }}
                      <span class="block text-body-sm text-muted">{{
                        size.branchPriceVnd === undefined ? 'Giá mặc định' : 'Giá chi nhánh'
                      }}</span>
                      @if (canManage()) {
                        <button nz-button nzType="link" nzSize="small" type="button" (click)="target.set(price(row.name, size))">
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
                              [disabled]="pending() !== null && pending() !== row.itemId"
                              [nzLoading]="pending() === row.itemId"
                              (click)="markSoldOut(row.itemId, !row.soldOut)"
                            >
                              {{ row.soldOut ? 'Có hàng lại' : 'Báo hết hàng' }}<span class="sr-only"> {{ row.name }}</span>
                            </button>
                            <button nz-button nzSize="small" nzDanger type="button" (click)="unlisting.open(row)">
                              Ngừng bán tại chi nhánh<span class="sr-only"> {{ row.name }}</span>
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

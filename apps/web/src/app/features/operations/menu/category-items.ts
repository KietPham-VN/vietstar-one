import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { MenuService } from '@vietstar/api-client/operations/menu'
import { NzTableModule } from 'ng-zorro-antd/table'
import { formatVnd } from '../../../core/operations/values'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DetailLink } from '../../../shared/ui/detail-link'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { MenuStatus } from './status-toggle'

/**
 * The items of one category (ListMenuItems), by name, a page at a time with the cursor footer: one row per size with
 * its default price, and the status of the item and of a stopped size. Every category's table has the same column widths.
 */
@Component({
  selector: 'vs-category-items',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, NzTableModule, CursorFooter, DetailLink, QueryState, EmptyState, TableScroll, MenuStatus],
  template: `
    <vs-query-state [query]="pages" [compact]="true" [skeleton]="{ columns: 5, rows: 3 }">
      <ng-template>
        <vs-table-scroll>
          <nz-table
            #table
            class="block min-w-160"
            [nzData]="items()"
            [nzFrontPagination]="false"
            [nzShowPagination]="false"
            [nzNoResult]="noItems"
            nzSize="middle"
            nzTableLayout="fixed"
          >
            <caption class="sr-only">
              {{ categoryName() }}
            </caption>
            <thead>
              <tr>
                <!-- Fixed shares, so the columns of every category's table line up down the page. -->
                <th nzWidth="30%">Món</th>
                <th nzWidth="15%">Cỡ</th>
                <th nzWidth="20%" class="text-right">Giá mặc định (VND)</th>
                <th nzWidth="20%">Trạng thái</th>
                <th nzWidth="15%"><span class="sr-only">Thao tác</span></th>
              </tr>
            </thead>
            <tbody>
              @for (item of table.data; track item.id) {
                @for (variant of item.variants; track variant.id; let first = $first, last = $last) {
                  <!-- The sizes of an item are one group: a line only below the last. -->
                  <tr [class]="last ? '' : '[&>td]:border-b-0'">
                    <td class="text-label-lg">
                      @if (first) {
                        <a class="text-primary hover:underline" [routerLink]="['/operations/menu/items', item.id]">{{ item.name }}</a>
                      }
                    </td>
                    <td>{{ variant.name || 'Một cỡ' }}</td>
                    <td class="text-right tabular-nums">{{ vnd(variant.priceVnd) }}</td>
                    <td>
                      @if (first || !variant.active) {
                        <vs-menu-status [active]="item.active && variant.active" />
                      }
                    </td>
                    <td class="text-right">
                      @if (first) {
                        <vs-detail-link [link]="['/operations/menu/items', item.id]" [name]="item.name" />
                      }
                    </td>
                  </tr>
                }
              }
            </tbody>
          </nz-table>
        </vs-table-scroll>
        <ng-template #noItems><vs-empty-state title="Danh mục chưa có món" /></ng-template>
        <vs-cursor-footer [pages]="pages" [rowCount]="items().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
      </ng-template>
    </vs-query-state>
  `,
})
export class CategoryItems {
  readonly categoryId = input.required<string>()
  /** The table's caption. */
  readonly categoryName = input.required<string>()
  protected readonly vnd = formatVnd
  protected readonly pageSize = signal(25)
  protected readonly pages = injectCursorPages(() => ({
    method: MenuService.method.listMenuItems,
    input: (pageToken) => ({ categoryId: this.categoryId(), pageSize: this.pageSize(), pageToken }),
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly items = computed(() => this.pages.page()?.items ?? [])
}

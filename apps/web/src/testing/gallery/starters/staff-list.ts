// Starter: a staff list. Copy it into features/<area>/, then change the service, the columns, the words and the links.
import { ChangeDetectionStrategy, Component, computed, linkedSignal, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { RouterLink } from '@angular/router'
import { LucidePlus, LucideSearch } from '@lucide/angular'
import { ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import { categoryLabel, STATUS_CODES, STATUS_LIST, statusLabel } from '../../../app/core/catalog/catalog'
import { formatVnd } from '../../../app/core/operations/values'
import { injectCursorPages } from '../../../app/core/query/cursor-pages'
import { optionalEnum } from '../../../app/core/routing/search-params'
import { injectUrlState } from '../../../app/core/routing/url-state'
import { CursorFooter } from '../../../app/shared/ui/cursor-footer'
import { DetailLink } from '../../../app/shared/ui/detail-link'
import { DateTime } from '../../../app/shared/ui/form-field'
import { ListStatus } from '../../../app/shared/ui/list-status'
import { MoreFilters } from '../../../app/shared/ui/more-filters'
import { PageHeader, Panel } from '../../../app/shared/ui/page-header'
import { QueryState } from '../../../app/shared/ui/query-state'
import { type SortColumn, SortHeader, sortOf } from '../../../app/shared/ui/sort'
import { EmptyState } from '../../../app/shared/ui/states'
import { TableScroll } from '../../../app/shared/ui/table-scroll'

const COLUMNS: readonly SortColumn[] = [
  { key: 'name', label: 'Tên sản phẩm' },
  { key: 'price', label: 'Giá' },
  { key: 'updated_at', label: 'Cập nhật lần cuối' },
]
const LAST_CHANGED_FIRST = '-updated_at'

@Component({
  selector: 'vs-staff-list-starter',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucidePlus,
    LucideSearch,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    CursorFooter,
    DateTime,
    DetailLink,
    EmptyState,
    ListStatus,
    MoreFilters,
    PageHeader,
    Panel,
    QueryState,
    SortHeader,
    TableScroll,
  ],
  template: `
    <!-- In the application, show the action only to a user who may take it: *vsCan="P.productsCreate". -->
    <vs-page-header title="Sản phẩm" description="Thiết bị và phụ kiện hiển thị trên website.">
      <a vsActions nz-button nzType="primary" routerLink="/staff-form"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm sản phẩm</a
      >
    </vs-page-header>

    <form
      role="search"
      aria-label="Lọc sản phẩm"
      class="mb-section space-y-2 rounded-md border border-border bg-surface p-bar"
      (submit)="$event.preventDefault(); apply()"
    >
      <div class="flex flex-wrap items-end gap-bar">
        <div class="min-w-56 flex-1 space-y-1">
          <label for="list-search" class="block text-label-md text-muted">Tìm sản phẩm</label>
          <input
            nz-input
            id="list-search"
            name="q"
            type="search"
            maxlength="100"
            placeholder="Tên hoặc thương hiệu"
            [ngModel]="draftQ()"
            (ngModelChange)="draftQ.set($event)"
          />
        </div>
        <vs-more-filters [count]="status() ? 1 : 0">
          <div class="space-y-1">
            <label for="list-status" class="block text-label-md text-muted">Trạng thái hiển thị</label>
            <select
              id="list-status"
              name="status"
              class="vs-native-select w-full sm:w-44"
              [ngModel]="status() ?? ''"
              (ngModelChange)="apply({ status: $event })"
            >
              <option value="">Tất cả</option>
              @for (code of statuses; track code) {
                <option [value]="code">{{ statusText(statusCodes[code]) }}</option>
              }
            </select>
          </div>
        </vs-more-filters>
        <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
      </div>
      <vs-list-status
        [count]="pages.page() ? rows().length + ' sản phẩm trên trang này' : ''"
        [filtered]="filtered()"
        [columns]="columns"
        [sort]="order()"
        [fallback]="fallback"
        (sortChange)="apply({ sort: $event })"
        (cleared)="clear()"
      />
    </form>

    <!-- The panel is outside the query state, so its frame does not move when the rows replace the skeleton. -->
    <vs-panel>
      <vs-query-state [query]="pages" [skeleton]="{ columns: 6, rows: 10 }">
        <ng-template>
          <vs-table-scroll>
            <nz-table
              #table
              class="block min-w-220"
              [nzData]="rows()"
              [nzFrontPagination]="false"
              [nzShowPagination]="false"
              [nzNoResult]="empty"
              nzTableLayout="fixed"
              nzSize="middle"
            >
              <caption class="sr-only">
                Sản phẩm
              </caption>
              <thead>
                <tr>
                  <!-- A fixed layout shares the width equally: give the long column more. -->
                  <th nzWidth="32%" vsSort="name" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">
                    Sản phẩm
                  </th>
                  <th>Nhóm</th>
                  <th>Trạng thái</th>
                  <!-- The unit is in the heading; the cells hold numbers only, on the right. -->
                  <th vsSort="price" class="text-right" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">
                    Giá (VND)
                  </th>
                  <th vsSort="updated_at" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">
                    Cập nhật lần cuối
                  </th>
                  <th><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (row of table.data; track row.id) {
                  <tr>
                    <td>
                      <a [routerLink]="['/staff-detail', row.id]" class="text-label-lg text-primary hover:underline">{{ row.name }}</a>
                    </td>
                    <td>{{ categoryText(row.category) }}</td>
                    <td>
                      <nz-tag [nzColor]="row.status === published ? 'success' : 'default'">{{ statusText(row.status) }}</nz-tag>
                    </td>
                    <td class="text-right tabular-nums">{{ row.priceVnd === undefined ? '—' : vnd(row.priceVnd) }}</td>
                    <td><vs-date-time [value]="row.updatedAt" /></td>
                    <td class="text-right"><vs-detail-link [link]="['/staff-detail', row.id]" [name]="row.name" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #empty>
            @if (filtered()) {
              <vs-empty-state title="Không có sản phẩm phù hợp với bộ lọc" description="Bỏ bớt bộ lọc hoặc tìm bằng từ khác.">
                <button nz-button type="button" (click)="clear()">Xóa bộ lọc</button>
              </vs-empty-state>
            } @else {
              <vs-empty-state title="Chưa có sản phẩm nào" description="Thêm sản phẩm đầu tiên để bắt đầu." />
            }
          </ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </ng-template>
      </vs-query-state>
    </vs-panel>
  `,
})
export class StaffListStarter {
  /** The filters and the order live in the address, so a reload, a link and Back keep them. */
  private readonly url = injectUrlState()
  private readonly search = computed(() => this.url.param('q').trim())
  protected readonly status = computed(() => optionalEnum(STATUS_LIST, this.url.param('status')))
  protected readonly order = computed(() => sortOf(COLUMNS, this.url.param('sort'), LAST_CHANGED_FIRST))
  protected readonly filtered = computed(() => Boolean(this.search() || this.status()))
  protected readonly draftQ = linkedSignal(() => this.search())
  protected readonly pageSize = signal(25)

  protected readonly pages = injectCursorPages(() => {
    const status = this.status()
    const filters = { search: this.search(), status: status ? STATUS_CODES[status] : ProductStatus.UNSPECIFIED, sort: this.order() }
    return {
      method: ProductService.method.listProducts,
      input: (pageToken) => ({ ...filters, pageSize: this.pageSize(), pageToken }),
      nextPageToken: (page) => page.nextPageToken,
    }
  })
  protected readonly rows = computed(() => this.pages.page()?.products ?? [])

  protected readonly columns = COLUMNS
  protected readonly fallback = LAST_CHANGED_FIRST
  protected readonly statuses = STATUS_LIST
  protected readonly statusCodes = STATUS_CODES
  protected readonly published = ProductStatus.PUBLISHED
  protected readonly statusText = statusLabel
  protected readonly categoryText = categoryLabel
  protected readonly vnd = formatVnd

  /** A changed filter or order goes to the address together with what is typed in the search field. */
  protected apply(change: Readonly<Record<string, string>> = {}): void {
    this.url.go({ q: this.draftQ().trim(), ...change })
  }

  /** Drops the filters and keeps the order. */
  protected clear(): void {
    this.draftQ.set('')
    this.apply({ status: '' })
  }
}

import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucideImageOff, LucidePlus, LucideSearch } from '@lucide/angular'
import { ProductCategory, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzTableModule } from 'ng-zorro-antd/table'
import { NzTagModule } from 'ng-zorro-antd/tag'
import {
  CATEGORY_CODES,
  CATEGORY_LIST,
  categoryLabel,
  formatPrice,
  STATUS_CODES,
  STATUS_LIST,
  statusLabel,
} from '../../../core/catalog/catalog'
import { P } from '../../../core/identity/permissions'
import { injectCursorPages } from '../../../core/query/cursor-pages'
import { definedOnly, optionalEnum, optionalString } from '../../../core/routing/search-params'
import { Can } from '../../../shared/ui/can'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DetailLink } from '../../../shared/ui/detail-link'
import { DateTime } from '../../../shared/ui/form-field'
import { ListStatus } from '../../../shared/ui/list-status'
import { MoreFilters } from '../../../shared/ui/more-filters'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { type SortColumn, SortHeader, sortOf } from '../../../shared/ui/sort'
import { EmptyState } from '../../../shared/ui/states'
import { TableScroll } from '../../../shared/ui/table-scroll'
import { productStatusColor } from './store-product'

const COLUMNS: readonly SortColumn[] = [
  { key: 'name', label: 'Tên sản phẩm' },
  { key: 'price', label: 'Giá tham khảo' },
  { key: 'updated_at', label: 'Cập nhật lần cuối' },
]
const LAST_CHANGED_FIRST = '-updated_at'

@Component({
  selector: 'vs-products-admin-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideImageOff,
    LucidePlus,
    LucideSearch,
    NzButtonModule,
    NzInputModule,
    NzTableModule,
    NzTagModule,
    Can,
    CursorFooter,
    DateTime,
    DetailLink,
    ListStatus,
    MoreFilters,
    PageHeader,
    QueryState,
    SortHeader,
    EmptyState,
    TableScroll,
  ],
  template: `
    <vs-page-header title="Sản phẩm" description="Quản lý sản phẩm hiển thị trên website công khai.">
      <a vsActions *vsCan="P.productsCreate" nz-button nzType="primary" routerLink="/admin/products/new"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm sản phẩm</a
      >
    </vs-page-header>
    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 space-y-2 rounded-md border border-border bg-surface p-3">
        <div class="flex flex-wrap items-end gap-3">
          <div class="min-w-56 flex-1 space-y-1">
            <label for="products-search" class="block text-label-md text-muted">Tìm sản phẩm</label>
            <input
              nz-input
              id="products-search"
              name="q"
              type="search"
              maxlength="100"
              placeholder="Tên, thương hiệu, model…"
              [ngModel]="draftQ()"
              (ngModelChange)="draftQ.set($event)"
            />
          </div>
          <vs-more-filters [count]="(statusFilter() ? 1 : 0) + (categoryFilter() ? 1 : 0)">
            <div class="space-y-1">
              <label for="products-status" class="block text-label-md text-muted">Trạng thái</label>
              <select
                id="products-status"
                name="status"
                class="vs-native-select w-full sm:w-44"
                [ngModel]="statusFilter() ?? ''"
                (ngModelChange)="apply({ status: $event })"
              >
                <option value="">Tất cả</option>
                @for (code of statusList; track code) {
                  <option [value]="code">{{ statusText(statusCodes[code]) }}</option>
                }
              </select>
            </div>
            <div class="space-y-1">
              <label for="products-category" class="block text-label-md text-muted">Nhóm sản phẩm</label>
              <select
                id="products-category"
                name="category"
                class="vs-native-select w-full sm:w-52"
                [ngModel]="categoryFilter() ?? ''"
                (ngModelChange)="apply({ category: $event })"
              >
                <option value="">Tất cả</option>
                @for (code of categoryList; track code) {
                  <option [value]="code">{{ categoryText(categoryCodes[code]) }}</option>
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
      </div>
    </form>
    <vs-query-state [query]="pages" [skeleton]="{ columns: 7 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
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
                Sản phẩm
              </caption>
              <thead>
                <tr>
                  <th vsSort="name" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">Sản phẩm</th>
                  <th class="whitespace-nowrap">Nhóm sản phẩm</th>
                  <th>Trạng thái</th>
                  <th vsSort="price" class="text-right" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">
                    Giá tham khảo (VND)
                  </th>
                  <th>Ảnh</th>
                  <th vsSort="updated_at" [fallback]="fallback" [sort]="order()" (sortChange)="apply({ sort: $event })">
                    Cập nhật lần cuối
                  </th>
                  <th><span class="sr-only">Thao tác</span></th>
                </tr>
              </thead>
              <tbody>
                @for (product of table.data; track product.id) {
                  <tr>
                    <td>
                      <div class="flex items-center gap-3">
                        @if (product.cover; as cover) {
                          <img [src]="cover.thumbnailUrl" alt="" class="size-9 shrink-0 rounded-xs border border-border object-cover" />
                        } @else {
                          <span
                            class="flex size-9 shrink-0 items-center justify-center rounded-xs border border-border bg-surface-subtle text-faint"
                          >
                            <svg lucideImageOff class="size-4" [strokeWidth]="1.75" aria-hidden="true"></svg>
                          </span>
                        }
                        <!-- A long name takes the lines it needs; the slug follows from it, so it may be cut. -->
                        <div class="max-w-96 min-w-56">
                          <a
                            [routerLink]="['/admin/products', product.id]"
                            class="block text-label-lg break-words text-primary hover:underline"
                            >{{ product.name }}</a
                          >
                          <code class="line-clamp-1 font-mono text-mono-sm break-all text-muted">{{ product.slug }}</code>
                        </div>
                      </div>
                    </td>
                    <td>{{ categoryText(product.category) }}</td>
                    <td><nz-tag [nzColor]="statusColor(product.status)">{{ statusText(product.status) }}</nz-tag></td>
                    <td class="text-right tabular-nums">{{ price(product.priceVnd) }}</td>
                    <td><nz-tag [nzColor]="product.imageCount > 0 ? 'default' : 'warning'">{{ product.imageCount }}</nz-tag></td>
                    <td><vs-date-time [value]="product.updatedAt" /></td>
                    <td class="text-right"><vs-detail-link [link]="['/admin/products', product.id]" [name]="product.name" /></td>
                  </tr>
                }
              </tbody>
            </nz-table>
          </vs-table-scroll>
          <ng-template #empty
            ><vs-empty-state [title]="filtered() ? 'Không có sản phẩm phù hợp với bộ lọc' : 'Chưa có sản phẩm nào'"
          /></ng-template>
          <vs-cursor-footer [pages]="pages" [rowCount]="rows().length" [pageSize]="pageSize()" (pageSizeChange)="pageSize.set($event)" />
        </div>
      </ng-template>
    </vs-query-state>
  `,
})
export class ProductsAdminPage {
  private readonly router = inject(Router)
  protected readonly P = P
  readonly q = input<string>()
  readonly status = input<string>()
  readonly category = input<string>()
  readonly sort = input<string>()
  protected readonly search = computed(() => optionalString(this.q(), 100)?.trim() || undefined)
  protected readonly statusFilter = computed(() => optionalEnum(STATUS_LIST, this.status()))
  protected readonly categoryFilter = computed(() => optionalEnum(CATEGORY_LIST, this.category()))
  protected readonly filtered = computed(() => Boolean(this.search() || this.statusFilter() || this.categoryFilter()))
  protected readonly columns = COLUMNS
  protected readonly fallback = LAST_CHANGED_FIRST
  protected readonly order = computed(() => sortOf(COLUMNS, this.sort(), LAST_CHANGED_FIRST))
  protected readonly draftQ = linkedSignal(() => this.search() ?? '')
  protected readonly pageSize = signal(25)
  protected readonly statusList = STATUS_LIST
  protected readonly categoryList = CATEGORY_LIST
  protected readonly statusCodes = STATUS_CODES
  protected readonly categoryCodes = CATEGORY_CODES
  protected readonly statusText = statusLabel
  protected readonly categoryText = categoryLabel
  protected readonly statusColor = productStatusColor
  protected readonly price = formatPrice

  protected readonly pages = injectCursorPages(() => ({
    method: ProductService.method.listProducts,
    input: (pageToken) => {
      const status = this.statusFilter()
      const category = this.categoryFilter()
      return {
        pageSize: this.pageSize(),
        pageToken,
        search: this.search() ?? '',
        status: status ? STATUS_CODES[status] : ProductStatus.UNSPECIFIED,
        category: category ? CATEGORY_CODES[category] : ProductCategory.UNSPECIFIED,
        sort: this.order(),
      }
    },
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly rows = computed(() => this.pages.page()?.products ?? [])

  protected apply(change: { status?: string; category?: string; sort?: string } = {}): void {
    const status = 'status' in change ? optionalEnum(STATUS_LIST, change.status) : this.statusFilter()
    const category = 'category' in change ? optionalEnum(CATEGORY_LIST, change.category) : this.categoryFilter()
    const order = change.sort ?? this.order()
    const sort = order === LAST_CHANGED_FIRST ? undefined : order
    void this.router.navigate(['/admin/products'], {
      queryParams: definedOnly({ q: this.draftQ().trim() || undefined, status, category, sort }),
    })
  }

  /** Drops the filters and keeps the order. */
  protected clear(): void {
    this.draftQ.set('')
    this.apply({ status: '', category: '' })
  }
}

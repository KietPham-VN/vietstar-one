import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, signal } from '@angular/core'
import { FormsModule } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { LucideImageOff, LucidePlus, LucideSearch, LucideX } from '@lucide/angular'
import { ProductCategory, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { NzButtonModule } from 'ng-zorro-antd/button'
import { NzInputModule } from 'ng-zorro-antd/input'
import { NzSelectModule } from 'ng-zorro-antd/select'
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
import { cursorPagesFor } from '../../../core/forms/cursor-pages'
import { P } from '../../../core/identity/permissions'
import { injectInfiniteQuery } from '../../../core/query/query'
import { definedOnly, optionalEnum, optionalString } from '../../../core/routing/search-params'
import { Can } from '../../../shared/ui/can'
import { CursorFooter } from '../../../shared/ui/cursor-footer'
import { DateTime } from '../../../shared/ui/form-field'
import { PageHeader } from '../../../shared/ui/page-header'
import { QueryState } from '../../../shared/ui/query-state'
import { EmptyState } from '../../../shared/ui/states'
import { productStatusColor } from './store-product'

@Component({
  selector: 'vs-products-admin-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormsModule,
    RouterLink,
    LucideImageOff,
    LucidePlus,
    LucideSearch,
    LucideX,
    NzButtonModule,
    NzInputModule,
    NzSelectModule,
    NzTableModule,
    NzTagModule,
    Can,
    CursorFooter,
    DateTime,
    PageHeader,
    QueryState,
    EmptyState,
  ],
  template: `
    <vs-page-header title="Sản phẩm" description="Quản lý sản phẩm hiển thị trên website công khai.">
      <a vsActions *vsCan="P.productsCreate" nz-button nzType="primary" routerLink="/admin/products/new"
        ><svg lucidePlus class="size-4" aria-hidden="true"></svg>Thêm sản phẩm</a
      >
    </vs-page-header>
    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface p-2">
        <label for="products-search" class="sr-only">Tìm theo tên, thương hiệu, model hoặc slug</label>
        <input
          nz-input
          id="products-search"
          name="q"
          type="search"
          maxlength="100"
          class="min-w-56 flex-1"
          placeholder="Tìm theo tên, thương hiệu, model hoặc slug"
          [ngModel]="draftQ()"
          (ngModelChange)="draftQ.set($event)"
        />
        <label for="products-status" class="sr-only">Lọc theo trạng thái</label>
        <nz-select
          nzId="products-status"
          name="status"
          class="w-44"
          [ngModel]="statusFilter() ?? ''"
          (ngModelChange)="apply({ status: $event })"
        >
          <nz-option nzValue="" nzLabel="Trạng thái: Tất cả" />
          @for (code of statusList; track code) {
            <nz-option [nzValue]="code" [nzLabel]="statusText(statusCodes[code])" />
          }
        </nz-select>
        <label for="products-category" class="sr-only">Lọc theo nhóm</label>
        <nz-select
          nzId="products-category"
          name="category"
          class="w-52"
          [ngModel]="categoryFilter() ?? ''"
          (ngModelChange)="apply({ category: $event })"
        >
          <nz-option nzValue="" nzLabel="Nhóm sản phẩm: Tất cả" />
          @for (code of categoryList; track code) {
            <nz-option [nzValue]="code" [nzLabel]="categoryText(categoryCodes[code])" />
          }
        </nz-select>
        <button nz-button type="submit"><svg lucideSearch class="size-4" aria-hidden="true"></svg>Tìm kiếm</button>
        @if (filtered()) {
          <a nz-button nzType="text" routerLink="/admin/products"><svg lucideX class="size-4" aria-hidden="true"></svg>Xóa bộ lọc</a>
        }
        @if (products.data()) {
          <span class="ml-auto px-2 text-body-sm text-muted tabular-nums">{{ rows().length }} sản phẩm trên trang này</span>
        }
      </div>
    </form>
    <vs-query-state [query]="products" [skeleton]="{ columns: 6 }">
      <ng-template>
        <div class="overflow-hidden rounded-md border border-border bg-surface">
          <nz-table #table [nzData]="rows()" [nzFrontPagination]="false" [nzShowPagination]="false" [nzNoResult]="empty" nzSize="middle">
            <caption class="sr-only">
              Sản phẩm
            </caption>
            <thead>
              <tr>
                <th>Sản phẩm</th>
                <th>Nhóm sản phẩm</th>
                <th>Trạng thái</th>
                <th>Giá tham khảo (VND)</th>
                <th>Ảnh</th>
                <th>Cập nhật lần cuối</th>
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
                      <div class="min-w-0">
                        <a
                          [routerLink]="['/admin/products', product.id]"
                          class="block truncate text-label-lg text-foreground hover:text-primary hover:underline"
                          >{{ product.name }}</a
                        >
                        <code class="font-mono text-mono-sm text-muted">{{ product.slug }}</code>
                      </div>
                    </div>
                  </td>
                  <td>{{ categoryText(product.category) }}</td>
                  <td><nz-tag [nzColor]="statusColor(product.status)">{{ statusText(product.status) }}</nz-tag></td>
                  <td class="tabular-nums">{{ price(product.priceVnd) }}</td>
                  <td><nz-tag [nzColor]="product.imageCount > 0 ? 'default' : 'warning'">{{ product.imageCount }}</nz-tag></td>
                  <td><vs-date-time [value]="product.updatedAt" /></td>
                </tr>
              }
            </tbody>
          </nz-table>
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
  protected readonly search = computed(() => optionalString(this.q(), 100)?.trim() || undefined)
  protected readonly statusFilter = computed(() => optionalEnum(STATUS_LIST, this.status()))
  protected readonly categoryFilter = computed(() => optionalEnum(CATEGORY_LIST, this.category()))
  protected readonly filtered = computed(() => Boolean(this.search() || this.statusFilter() || this.categoryFilter()))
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

  protected readonly products = injectInfiniteQuery(() => {
    const status = this.statusFilter()
    const category = this.categoryFilter()
    return {
      method: ProductService.method.listProducts,
      input: {
        pageSize: this.pageSize(),
        pageToken: '',
        search: this.search() ?? '',
        status: status ? STATUS_CODES[status] : ProductStatus.UNSPECIFIED,
        category: category ? CATEGORY_CODES[category] : ProductCategory.UNSPECIFIED,
      },
      pageParamKey: 'pageToken',
      getNextPageParam: (last) => last.nextPageToken || undefined,
    }
  })
  protected readonly pages = cursorPagesFor(this.products, () => [
    this.search(),
    this.statusFilter(),
    this.categoryFilter(),
    this.pageSize(),
  ])
  protected readonly rows = computed(() => this.pages.page()?.products ?? [])

  protected apply(change: { status?: string; category?: string } = {}): void {
    const status = 'status' in change ? optionalEnum(STATUS_LIST, change.status) : this.statusFilter()
    const category = 'category' in change ? optionalEnum(CATEGORY_LIST, change.category) : this.categoryFilter()
    void this.router.navigate(['/admin/products'], { queryParams: definedOnly({ q: this.draftQ().trim() || undefined, status, category }) })
  }
}

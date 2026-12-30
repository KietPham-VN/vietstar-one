import { ChangeDetectionStrategy, Component, computed, effect, inject, input, linkedSignal } from '@angular/core'
import { Router, RouterLink } from '@angular/router'
import { LucideSearch, LucideX } from '@lucide/angular'
import { ProductCategory, ProductCondition } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { CATEGORY_KEYS, CATEGORY_LABELS, CONDITION_KEYS, CONDITION_LABELS } from '../../core/catalog/catalog-codes'
import { CATEGORY_CODES, CONDITION_CODES } from '../../core/catalog/catalog'
import { injectCursorPages } from '../../core/query/cursor-pages'
import { definedOnly, optionalEnum, optionalString } from '../../core/routing/search-params'
import { DocumentMeta } from '../../core/seo/document-meta'
import { PageHeader } from '../../shared/ui/page-header'
import { EmptyState, ErrorState } from '../../shared/ui/states'
import { ContactActions, ProductCard, ProductGridSkeleton } from './catalog-ui'
import { productsMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'

const PAGE_SIZE = 12
const SEARCH_MAX = 100

/** The public catalog: search, category and condition filters in the address bar, and a "load more" list of 12 per page. */
@Component({
  selector: 'vs-products-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideSearch, LucideX, PageHeader, EmptyState, ErrorState, ContactActions, ProductCard, ProductGridSkeleton],
  template: `
    <vs-page-header title="Danh mục sản phẩm" description="Thiết bị và phụ kiện pha chế cà phê đang được Vietstar phân phối." />
    <form role="search" (submit)="$event.preventDefault(); apply()">
      <div class="mb-3 grid grid-cols-2 gap-2 rounded-md border border-border bg-surface p-2 sm:flex sm:flex-wrap sm:items-center">
        <div class="relative max-sm:col-span-full max-sm:row-start-1 max-sm:mr-14.5 sm:min-w-56 sm:flex-1">
          <label for="catalog-search" class="sr-only">Tìm theo tên, thương hiệu hoặc model</label>
          <svg lucideSearch class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint"></svg>
          <input
            #searchField
            id="catalog-search"
            type="search"
            [maxLength]="searchMax"
            placeholder="Tìm theo tên, thương hiệu hoặc model"
            [value]="draftQ()"
            (input)="draftQ.set(searchField.value)"
            class="h-control w-full rounded-sm border border-border-strong bg-surface pr-3 pl-12 text-body-md text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
          />
        </div>
        <div>
          <label for="catalog-category" class="sr-only">Nhóm sản phẩm</label>
          <select
            #categoryField
            id="catalog-category"
            class="vs-native-select w-full text-ellipsis max-sm:pl-2 max-sm:text-body-sm sm:w-64"
            [value]="categoryFilter() ?? ''"
            (change)="apply({ category: categoryField.value })"
          >
            <option value="">Tất cả nhóm</option>
            @for (code of categoryKeys; track code) {
              <option [value]="code" [selected]="code === categoryFilter()">{{ categoryLabels[code] }}</option>
            }
          </select>
        </div>
        <div>
          <label for="catalog-condition" class="sr-only">Tình trạng</label>
          <select
            #conditionField
            id="catalog-condition"
            class="vs-native-select w-full text-ellipsis max-sm:pl-2 max-sm:text-body-sm sm:w-56"
            [value]="conditionFilter() ?? ''"
            (change)="apply({ condition: conditionField.value })"
          >
            <option value="">Mọi tình trạng</option>
            @for (code of conditionKeys; track code) {
              <option [value]="code" [selected]="code === conditionFilter()">{{ conditionLabels[code] }}</option>
            }
          </select>
        </div>
        <!-- Phones: beside the search box, in the place its margin leaves. -->
        <button
          type="submit"
          class="vs-button vs-button-secondary max-sm:col-start-2 max-sm:row-start-1 max-sm:justify-self-end max-sm:px-3"
        >
          <svg lucideSearch></svg><span class="max-sm:sr-only">Tìm kiếm</span>
        </button>
        @if (filtered()) {
          <a routerLink="/products" class="vs-button vs-button-ghost max-sm:col-span-2"><svg lucideX></svg>Xóa bộ lọc</a>
        }
      </div>
    </form>

    @if (products.isPending()) {
      <vs-product-grid-skeleton />
    } @else if (products.isError()) {
      <vs-error-state [error]="products.error()" (retry)="products.refetch()" />
    } @else if (items().length === 0) {
      <div class="rounded-md border border-border bg-surface">
        @if (filtered()) {
          <vs-empty-state title="Không có sản phẩm phù hợp" description="Thử bỏ bớt bộ lọc, tìm với từ khóa khác hoặc hỏi Vietstar.">
            <vs-contact-actions
              class="justify-center"
              ask="Hỏi Vietstar"
              [contact]="siteContact.data()?.contact"
              [topic]="{ q: search() }"
            />
          </vs-empty-state>
        } @else {
          <vs-empty-state title="Danh mục đang được cập nhật. Vui lòng liên hệ để được tư vấn thiết bị phù hợp.">
            <a routerLink="/contact" class="vs-button vs-button-secondary vs-button-sm">Liên hệ tư vấn</a>
          </vs-empty-state>
        }
      </div>
    } @else {
      <div class="flex flex-col gap-6 max-sm:gap-3">
        <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          <!-- The first row is on screen when the page opens: its photos load at once, the rest when they come near. -->
          @for (product of items(); track product.id) {
            <li class="min-w-0"><vs-product-card [product]="product" [eager]="$index < 4" /></li>
          }
        </ul>
        @if (products.nextError() !== undefined) {
          <vs-error-state title="Không tải được thêm sản phẩm" [error]="products.nextError()" (retry)="products.next()" />
        }
        @if (products.hasNext()) {
          <div class="flex justify-center">
            <button
              type="button"
              class="vs-button vs-button-secondary"
              [disabled]="products.busy()"
              [attr.aria-busy]="products.busy()"
              (click)="products.next()"
            >
              @if (products.busy()) {
                <span class="vs-spinner" aria-hidden="true"></span>
              }
              Xem thêm sản phẩm
            </button>
          </div>
        }
        <!-- Phones: above the list. "+": there are more than the ones shown. -->
        <p class="text-body-sm text-muted tabular-nums max-sm:order-first sm:text-center" [class.sm:hidden]="products.hasNext()">
          {{ items().length }}{{ products.hasNext() ? '+' : '' }} sản phẩm
        </p>
      </div>
    }
  `,
})
export class ProductsPage {
  private readonly router = inject(Router)
  /** Query parameters, bound by the router. */
  readonly q = input<string>()
  readonly category = input<string>()
  readonly condition = input<string>()

  protected readonly search = computed(() => optionalString(this.q(), SEARCH_MAX)?.trim() || undefined)
  protected readonly categoryFilter = computed(() => optionalEnum(CATEGORY_KEYS, this.category()))
  protected readonly conditionFilter = computed(() => optionalEnum(CONDITION_KEYS, this.condition()))
  protected readonly filtered = computed(() => Boolean(this.search() || this.categoryFilter() || this.conditionFilter()))
  /** The search box's text until submitted; follows the address bar. */
  protected readonly draftQ = linkedSignal(() => this.search() ?? '')

  protected readonly categoryKeys = CATEGORY_KEYS
  protected readonly categoryLabels = CATEGORY_LABELS
  protected readonly conditionKeys = CONDITION_KEYS
  protected readonly conditionLabels = CONDITION_LABELS
  protected readonly searchMax = SEARCH_MAX

  /** "Load more": every loaded page stays on screen. */
  protected readonly products = injectCursorPages(() => ({
    method: PublicCatalogService.method.listPublishedProducts,
    input: (pageToken) => {
      const category = this.categoryFilter()
      const condition = this.conditionFilter()
      return {
        pageSize: PAGE_SIZE,
        pageToken,
        search: this.search() ?? '',
        category: category ? CATEGORY_CODES[category] : ProductCategory.UNSPECIFIED,
        condition: condition ? CONDITION_CODES[condition] : ProductCondition.UNSPECIFIED,
      }
    },
    nextPageToken: (page) => page.nextPageToken,
  }))
  protected readonly items = computed(() => this.products.pages().flatMap((page) => page.products))

  protected readonly siteContact = injectSiteContact()

  constructor() {
    const meta = inject(DocumentMeta)
    const setStatus = injectResponseStatus()
    effect(() => {
      if (this.products.isError() || this.siteContact.isError()) setStatus(503)
      // Searches are not indexed; a category is its own page.
      meta.apply(productsMeta(this.siteContact.data()?.contact, this.categoryFilter(), Boolean(this.search() || this.conditionFilter())))
    })
  }

  protected apply(change: { category?: string; condition?: string } = {}): void {
    const category = 'category' in change ? optionalEnum(CATEGORY_KEYS, change.category) : this.categoryFilter()
    const condition = 'condition' in change ? optionalEnum(CONDITION_KEYS, change.condition) : this.conditionFilter()
    void this.router.navigate(['/products'], {
      queryParams: definedOnly({
        q: this.draftQ().trim() || undefined,
        category: category,
        condition: condition,
      }),
    })
  }
}

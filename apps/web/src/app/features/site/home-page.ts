import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArrowRight } from '@lucide/angular'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { CATEGORY_LABELS, CATEGORY_KEYS } from '../../core/catalog/catalog-codes'
import { hasContact } from '../../core/catalog/catalog'
import { injectQuery } from '../../core/query/query'
import { DocumentMeta, PUBLIC_ORIGIN } from '../../core/seo/document-meta'
import { EmptyState, ErrorState } from '../../shared/ui/states'
import { ContactActions, ContactDetails, ProductCard, ProductGridSkeleton } from './catalog-ui'
import { homeMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'

const LATEST_COUNT = 8

/** Website home: a short factual introduction, categories, the latest published products and contact details. */
@Component({
  selector: 'vs-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowRight, EmptyState, ErrorState, ContactActions, ContactDetails, ProductCard, ProductGridSkeleton],
  host: { class: 'block space-y-10' },
  template: `
    @let contact = siteContact.data()?.contact;
    <section aria-labelledby="home-title" class="max-w-3xl space-y-3">
      <h1 id="home-title" class="text-headline-lg text-foreground">Thiết bị pha chế cà phê cho quán và doanh nghiệp</h1>
      <p class="text-body-md text-muted">
        Vietstar cung cấp máy pha espresso, máy xay, thiết bị pha thủ công, hệ thống lọc nước, phụ kiện và linh kiện thay thế. Danh mục dưới
        đây do nhân viên Vietstar cập nhật.
      </p>
      <div class="flex flex-wrap gap-2 pt-1">
        <a routerLink="/products" class="vs-button vs-button-primary">Xem danh mục sản phẩm <svg lucideArrowRight></svg></a>
        <a routerLink="/contact" class="vs-button vs-button-secondary">Liên hệ tư vấn</a>
      </div>
      @if (contact?.phone || contact?.zaloPhone) {
        <vs-contact-actions class="pt-1" [contact]="contact" />
      }
    </section>

    <section aria-labelledby="home-categories" class="space-y-3">
      <h2 id="home-categories" class="text-headline-md text-foreground">Nhóm sản phẩm</h2>
      <ul class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        @for (category of categories; track category) {
          <li>
            <a
              routerLink="/products"
              [queryParams]="{ category }"
              class="flex items-center justify-between gap-3 rounded-md border border-border bg-surface px-4 py-3 text-label-lg text-foreground transition-colors duration-100 ease-out hover:border-border-strong hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {{ labels[category] }}
              <svg lucideArrowRight class="size-4 text-faint"></svg>
            </a>
          </li>
        }
      </ul>
    </section>

    <section aria-labelledby="home-latest" class="space-y-3">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="home-latest" class="text-headline-md text-foreground">Sản phẩm mới cập nhật</h2>
        @if (products().length > 0) {
          <a routerLink="/products" class="text-label-lg text-primary underline-offset-2 hover:underline">Xem tất cả sản phẩm</a>
        }
      </div>
      @if (latest.isPending()) {
        <vs-product-grid-skeleton [count]="4" />
      } @else if (latest.isError()) {
        <vs-error-state [error]="latest.error()" (retry)="latest.refetch()" />
      } @else if (products().length === 0) {
        <div class="rounded-md border border-border bg-surface">
          <vs-empty-state title="Danh mục đang được cập nhật. Vui lòng liên hệ để được tư vấn thiết bị phù hợp." />
        </div>
      } @else {
        <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          @for (product of products(); track product.id) {
            <li class="min-w-0"><vs-product-card [product]="product" /></li>
          }
        </ul>
      }
    </section>

    @if (hasContact(contact)) {
      <section class="max-w-3xl overflow-hidden rounded-md border border-border bg-surface">
        <div class="border-b border-border px-4 py-3"><h2 class="text-headline-sm text-foreground">Thông tin liên hệ</h2></div>
        <div class="px-4 py-4"><vs-contact-details [contact]="contact" /></div>
      </section>
    }
  `,
})
export class HomePage {
  protected readonly siteContact = injectSiteContact()
  protected readonly latest = injectQuery(() => ({
    method: PublicCatalogService.method.listPublishedProducts,
    input: { pageSize: LATEST_COUNT },
  }))
  protected readonly products = computed(() => this.latest.data()?.products ?? [])
  protected readonly categories = CATEGORY_KEYS
  protected readonly labels = CATEGORY_LABELS
  protected readonly hasContact = hasContact

  constructor() {
    const meta = inject(DocumentMeta)
    const origin = inject(PUBLIC_ORIGIN)
    const setStatus = injectResponseStatus()
    effect(() => {
      if (this.latest.isPending() || this.siteContact.isPending()) return
      if (this.latest.isError() || this.siteContact.isError()) setStatus(503)
      const cover = this.products().find((product) => product.cover)?.cover
      meta.apply(
        homeMeta(
          this.siteContact.data()?.contact,
          cover && { url: cover.displayUrl, alt: '', width: cover.width, height: cover.height },
          origin,
        ),
      )
    })
  }
}

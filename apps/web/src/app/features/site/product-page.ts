import { ChangeDetectionStrategy, Component, computed, effect, inject, InjectionToken, input } from '@angular/core'
import { Router, RouterLink, type UrlTree } from '@angular/router'
import { Code } from '@connectrpc/connect'
import { LucideArrowLeft } from '@lucide/angular'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { hasCode } from '../../core/errors'
import { injectQuery } from '../../core/query/query'
import { DocumentMeta, PUBLIC_ORIGIN } from '../../core/seo/document-meta'
import { ErrorState, LoadingState } from '../../shared/ui/states'
import { ContactActions, ProductDetail } from './catalog-ui'
import { productMeta, productNotFoundMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'

/** The catalog as this tab last left it for a product, with its search and filters; the plain one until then. */
const CATALOG_LEFT = new InjectionToken<{ address: UrlTree | string }>('catalog left', { factory: () => ({ address: '/products' }) })

function injectCatalogLeft(): UrlTree | string {
  const left = inject(CATALOG_LEFT)
  const from = inject(Router).currentNavigation()?.previousNavigation?.finalUrl
  if (from?.root.children['primary']?.segments.join('/') === 'products') left.address = from
  return left.address
}

/** A published product. An unknown slug answers 404 with a `noindex` page; a catalog failure answers 503. */
@Component({
  selector: 'vs-product-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowLeft, ErrorState, LoadingState, ContactActions, ProductDetail],
  host: { class: 'block space-y-4' },
  template: `
    @let contact = siteContact.data()?.contact;
    <a
      [routerLink]="catalog"
      class="inline-flex max-sm:min-h-control items-center gap-1.5 text-label-lg text-primary underline-offset-2 hover:underline"
    >
      <svg lucideArrowLeft class="size-4"></svg>
      Quay lại danh mục
    </a>
    @if (query.isPending()) {
      <vs-loading-state />
    } @else if (notFound()) {
      <div class="rounded-md border border-border bg-surface">
        <div class="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
          <h1 class="text-headline-md text-foreground">Không tìm thấy sản phẩm</h1>
          <p class="max-w-md text-body-md text-muted">Sản phẩm không tồn tại hoặc đã ngừng hiển thị.</p>
          <vs-contact-actions class="justify-center" ask="Hỏi Vietstar" [contact]="contact" />
        </div>
      </div>
    } @else if (product(); as item) {
      <vs-product-detail [product]="item">
        <div class="space-y-2">
          <p class="text-label-lg text-foreground">Liên hệ để được tư vấn và báo giá</p>
          <!-- On phones the same actions sit in the bar at the bottom. -->
          <div class="hidden sm:block"><vs-contact-actions [contact]="contact" [topic]="{ product: slug() }" /></div>
          @if (contact?.phone || contact?.zaloPhone) {
            <a
              routerLink="/contact"
              fragment="contact-form"
              [queryParams]="{ product: slug() }"
              class="inline-flex items-center max-sm:min-h-control text-label-lg text-primary underline-offset-2 hover:underline"
              >Liên hệ về sản phẩm này</a
            >
          }
        </div>
      </vs-product-detail>
      <!-- Kept in reach on phones, where the actions above scroll away. The website's frame keeps its place free after the footer. -->
      <div data-testid="mobile-contact-bar" class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface px-4 py-3 sm:hidden">
        <vs-contact-actions [contact]="contact" [stretch]="true" [topic]="{ product: slug() }" />
      </div>
    } @else {
      <vs-error-state [error]="query.error()" (retry)="query.refetch()" />
    }
  `,
})
export class ProductPage {
  /** Route parameter, bound by the router. */
  readonly slug = input.required<string>()
  protected readonly catalog = injectCatalogLeft()
  protected readonly siteContact = injectSiteContact()
  protected readonly query = injectQuery(() => ({ method: PublicCatalogService.method.getPublishedProduct, input: { slug: this.slug() } }))
  protected readonly product = computed(() => this.query.data()?.product)
  protected readonly notFound = computed(() => this.query.isError() && hasCode(this.query.error(), Code.NotFound))

  constructor() {
    const meta = inject(DocumentMeta)
    const origin = inject(PUBLIC_ORIGIN)
    const setStatus = injectResponseStatus()
    effect(() => {
      const contact = this.siteContact.data()?.contact
      const product = this.product()
      if (this.notFound()) {
        setStatus(404)
        meta.apply(productNotFoundMeta(contact))
      } else if (product) {
        meta.apply(productMeta(contact, product, origin))
      } else if (this.query.isError()) {
        setStatus(503)
        meta.noindex(`Không thể tải dữ liệu | ${this.siteContact.siteName()}`)
      }
    })
  }
}

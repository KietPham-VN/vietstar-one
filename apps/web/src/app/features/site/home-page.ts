import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import {
  LucideArrowRight,
  LucideCoffee,
  LucideSettings2,
  LucideCupSoda,
  LucideDroplets,
  LucideWrench,
  LucidePackage,
  LucideListFilter,
  LucideFileText,
  LucideMessageCircle,
  LucidePhone,
} from '@lucide/angular'
import { ProductCategory } from '@vietstar/api-client/catalog'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { CATEGORY_LABELS, CATEGORY_KEYS } from '../../core/catalog/catalog-codes'
import { zaloHref } from '../../core/catalog/catalog'
import { injectQuery } from '../../core/query/query'
import { DocumentMeta, PUBLIC_ORIGIN } from '../../core/seo/document-meta'
import { homeMeta } from './seo'
import { injectResponseStatus, injectSiteContact } from './site-data'
import { ProductShelf } from './product-shelf'

/** Public storefront. Both shelves read the published catalog; contact is shared with the frame. */
@Component({
  selector: 'vs-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ProductShelf,
    LucideArrowRight,
    LucideCoffee,
    LucideSettings2,
    LucideCupSoda,
    LucideDroplets,
    LucideWrench,
    LucidePackage,
    LucideListFilter,
    LucideFileText,
    LucideMessageCircle,
    LucidePhone,
  ],
  host: { class: 'block' },
  templateUrl: './home-page.html',
  styleUrl: './home-page.css',
})
export class HomePage {
  protected readonly siteContact = injectSiteContact()
  protected readonly latest = injectQuery(() => ({
    method: PublicCatalogService.method.listPublishedProducts,
    input: { pageSize: 4 },
  }))
  protected readonly accessories = injectQuery(() => ({
    method: PublicCatalogService.method.listPublishedProducts,
    input: { pageSize: 4, category: ProductCategory.ACCESSORY },
  }))
  protected readonly products = computed(() => this.latest.data()?.products ?? [])
  protected readonly accessoryProducts = computed(() => this.accessories.data()?.products ?? [])
  protected readonly categories = CATEGORY_KEYS
  protected readonly labels = CATEGORY_LABELS
  protected readonly zaloHref = zaloHref

  constructor() {
    const meta = inject(DocumentMeta)
    const origin = inject(PUBLIC_ORIGIN)
    const setStatus = injectResponseStatus()
    effect(() => {
      if (this.latest.isPending() || this.accessories.isPending() || this.siteContact.isPending()) return
      if (this.latest.isError() || this.accessories.isError() || this.siteContact.isError()) setStatus(503)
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

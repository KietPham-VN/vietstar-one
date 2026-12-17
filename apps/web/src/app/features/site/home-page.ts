import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core'
import { RouterLink } from '@angular/router'
import {
  LucideArrowRight,
  LucideCheck,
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
  LucideStore,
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

interface StorefrontLine {
  image: string
  alt: string
  title: string
  description: string
  action: string
  link: string
  queryParams?: Record<string, string>
}

/** What Vietstar sells, in the owner's photographs. Groups without a catalog category lead to the contact page. */
const LINES: StorefrontLine[] = [
  {
    image: 'machine-grinder',
    alt: 'Máy pha espresso và máy xay cà phê đặt trên quầy',
    title: 'Máy pha & máy xay',
    description: 'Máy pha espresso đi cùng máy xay cho quầy pha máy.',
    action: 'Xem máy pha',
    link: '/products',
    queryParams: { category: 'espresso_machine' },
  },
  {
    image: 'barista-accessories',
    alt: 'Hộp đập bã, thảm nén, ca đong và dụng cụ pha chế',
    title: 'Phụ kiện pha chế',
    description: 'Hộp đập bã, thảm nén, ca đong, ca đánh sữa và dụng cụ quầy.',
    action: 'Xem phụ kiện',
    link: '/products',
    queryParams: { category: 'accessory' },
  },
  {
    image: 'cleaning-tools',
    alt: 'Chổi vệ sinh họng pha, bột vệ sinh máy pha và lưới lọc bít',
    title: 'Dụng cụ vệ sinh máy',
    description: 'Chổi vệ sinh họng pha, bột vệ sinh máy và lưới lọc bít.',
    action: 'Tìm dụng cụ vệ sinh',
    link: '/products',
    queryParams: { q: 'vệ sinh' },
  },
  {
    image: 'vita-coffee',
    alt: 'Túi cà phê hạt Vita đặt trên cà phê rang',
    title: 'Cà phê hạt Vita',
    description: 'Cà phê hạt rang đóng túi mang nhãn Vita của Vietstar.',
    action: 'Liên hệ đặt hàng',
    link: '/contact',
  },
]

/** Public storefront. Both shelves read the published catalog; contact is shared with the frame. */
@Component({
  selector: 'vs-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    ProductShelf,
    LucideArrowRight,
    LucideCheck,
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
    LucideStore,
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
  protected readonly lines = LINES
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

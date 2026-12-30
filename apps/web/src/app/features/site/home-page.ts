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
import { LeadForm } from './lead-form'
import { ProductShelf } from './product-shelf'

interface StorefrontLine {
  readonly src: string
  readonly srcset: string
  readonly title: string
  readonly description: string
  readonly action: string
  readonly link: string
  readonly queryParams?: Readonly<Record<string, string>>
  readonly fragment?: string
}

/** The 256 px rendition (a phone shows the photograph 112 px wide), the 640 px one and the large one, whose width differs per photograph. */
function photo(name: string, width: number): Pick<StorefrontLine, 'src' | 'srcset'> {
  const base = `/images/storefront/${name}`
  return { src: `${base}-640.webp`, srcset: `${base}-256.webp 256w, ${base}-640.webp 640w, ${base}.webp ${String(width)}w` }
}

/** What Vietstar sells, in the owner's photographs. Groups without a catalog category lead to the contact page. */
const LINES: readonly StorefrontLine[] = [
  {
    ...photo('machine-grinder', 928),
    title: 'Máy pha espresso',
    description: 'Máy pha cho quầy pha máy. Máy xay có nhóm riêng trong danh mục.',
    action: 'Xem máy pha',
    link: '/products',
    queryParams: { category: 'espresso_machine' },
  },
  {
    ...photo('barista-accessories', 1200),
    title: 'Phụ kiện pha chế',
    description: 'Hộp đập bã, thảm nén, ca đong, ca đánh sữa và dụng cụ quầy.',
    action: 'Xem phụ kiện',
    link: '/products',
    queryParams: { category: 'accessory' },
  },
  {
    ...photo('cleaning-tools', 1200),
    title: 'Dụng cụ vệ sinh máy',
    description: 'Chổi vệ sinh họng pha, bột vệ sinh máy và lưới lọc bít.',
    action: 'Tìm dụng cụ vệ sinh',
    link: '/products',
    queryParams: { q: 'vệ sinh' },
  },
  {
    ...photo('vita-coffee', 1200),
    title: 'Cà phê hạt Vita',
    description: 'Cà phê hạt rang đóng túi mang nhãn Vita của Vietstar.',
    action: 'Liên hệ đặt hàng',
    link: '/contact',
    queryParams: { topic: 'vita-coffee' },
    fragment: 'contact-form',
  },
]

/** Public storefront. Both shelves read the published catalog; contact is shared with the frame. */
@Component({
  selector: 'vs-home-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    RouterLink,
    LeadForm,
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
    input: { pageSize: 8, category: ProductCategory.ACCESSORY },
  }))
  protected readonly products = computed(() => this.latest.data()?.products ?? [])
  /** Four accessories the first shelf does not show already: twice as many are read, since it may show four. */
  protected readonly accessoryProducts = computed(() => {
    const shown = new Set(this.products().map((product) => product.id))
    return (this.accessories.data()?.products ?? []).filter((product) => !shown.has(product.id)).slice(0, 4)
  })
  /**
   * The server answered that nothing is published: consultation leads the introduction. The answer is the first shelf's,
   * rendered with the page and reused in the browser, so no request is added and the actions do not swap on hydration.
   * Loading or a failure is not an empty catalog.
   */
  protected readonly catalogEmpty = computed(() => this.latest.data()?.products.length === 0)
  /** Shelves with nothing published stay out of the page instead of showing an empty box. */
  protected readonly shelvesVisible = computed(
    () =>
      this.latest.isPending() ||
      this.accessories.isPending() ||
      this.latest.isError() ||
      this.accessories.isError() ||
      this.products().length > 0 ||
      this.accessoryProducts().length > 0,
  )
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

import { ChangeDetectionStrategy, Component } from '@angular/core'
import { create } from '@bufbuild/protobuf'
import { ProductSummarySchema } from '@vietstar/api-client/catalog'
import { ProductCard } from '../../../app/features/site/catalog-ui'
import { PageHeader } from '../../../app/shared/ui/page-header'
import { PRODUCTS } from '../backend'

/** Public product cards in the website's scale and grid (features/site/products-page.ts). */
@Component({
  selector: 'vs-gallery-public-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageHeader, ProductCard],
  host: { class: 'vs-storefront block min-h-svh bg-background text-foreground' },
  template: `
    <main id="main" class="mx-auto max-w-6xl px-4 py-8">
      <vs-page-header title="Danh mục sản phẩm" description="Thiết bị và phụ kiện pha chế cà phê." />
      <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        @for (product of products; track product.id) {
          <li class="min-w-0"><vs-product-card [product]="product" [eager]="true" /></li>
        }
      </ul>
    </main>
  `,
})
export class PublicCardPage {
  protected readonly products = PRODUCTS.slice(0, 4).map((product) => create(ProductSummarySchema, product))
}

import { ChangeDetectionStrategy, Component, input, output } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArrowRight } from '@lucide/angular'
import type { ProductSummary } from '@vietstar/api-client/catalog'
import { ErrorState } from '../../shared/ui/states'
import { ProductCard, ProductGridSkeleton } from './catalog-ui'

/** A public product shelf: uses the same cards and query states as the catalog. An empty shelf renders nothing. */
@Component({
  selector: 'vs-product-shelf',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowRight, ErrorState, ProductCard, ProductGridSkeleton],
  host: { '[attr.title]': 'null', class: 'block' },
  template: `
    @if (pending() || error() || products().length > 0) {
      <section [attr.aria-labelledby]="headingId()" class="space-y-6">
        <div class="flex flex-wrap items-end justify-between gap-4">
          <div class="space-y-2">
            <h2 [id]="headingId()" class="text-headline-md text-foreground">{{ title() }}</h2>
            <p class="max-w-2xl text-body-md text-muted">{{ description() }}</p>
          </div>
          <a routerLink="/products" [queryParams]="category() ? { category: category() } : {}" class="vs-button vs-button-secondary">
            Xem tất cả <svg lucideArrowRight [strokeWidth]="1.75"></svg>
          </a>
        </div>
        @if (pending()) {
          <vs-product-grid-skeleton [count]="4" />
        } @else if (error()) {
          <vs-error-state [error]="error()" (retry)="retry.emit()" />
        } @else {
          <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            @for (product of products(); track product.id) {
              <li class="min-w-0"><vs-product-card [product]="product" /></li>
            }
          </ul>
        }
      </section>
    }
  `,
})
export class ProductShelf {
  readonly headingId = input.required<string>()
  readonly title = input.required<string>()
  readonly description = input.required<string>()
  readonly category = input<string>()
  readonly products = input.required<ProductSummary[]>()
  readonly pending = input(false)
  readonly error = input<unknown>()
  readonly retry = output()
}

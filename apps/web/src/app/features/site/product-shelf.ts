import { ChangeDetectionStrategy, Component, input, output } from '@angular/core'
import { RouterLink } from '@angular/router'
import { LucideArrowRight } from '@lucide/angular'
import type { ProductSummary } from '@vietstar/api-client/catalog'
import { EmptyState, ErrorState } from '../../shared/ui/states'
import { ProductCard, ProductGridSkeleton } from './catalog-ui'

/** A public product shelf: uses the same cards and query states as the catalog. */
@Component({
  selector: 'vs-product-shelf',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, LucideArrowRight, EmptyState, ErrorState, ProductCard, ProductGridSkeleton],
  host: { class: 'block' },
  template: `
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
      } @else if (products().length === 0) {
        <div class="rounded-md border border-border bg-surface">
          <vs-empty-state title="Danh mục đang được cập nhật" description="Liên hệ để được tư vấn thiết bị phù hợp.">
            <a routerLink="/contact" class="vs-button vs-button-secondary">Liên hệ tư vấn</a>
          </vs-empty-state>
        </div>
      } @else {
        <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          @for (product of products(); track product.id) {
            <li class="min-w-0"><vs-product-card [product]="product" /></li>
          }
        </ul>
      }
    </section>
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

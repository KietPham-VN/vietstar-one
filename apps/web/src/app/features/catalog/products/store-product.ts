import { inject, InjectionToken } from '@angular/core'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { QueryClient } from '../../../core/query/query-client'

/** The product page's copy of the product it edits (provided by ProductEditPage). */
export const EDITED_PRODUCT = new InjectionToken<{ set(product: Product): void }>('EDITED_PRODUCT')

/**
 * Stores a product returned by a mutation, so the next change is sent with the
 * new version at once, and marks product lists (staff and public) as stale.
 */
export function injectStoreProduct(): (product: Product | undefined) => void {
  const client = inject(QueryClient)
  const edited = inject(EDITED_PRODUCT, { optional: true })
  return (product) => {
    if (product) edited?.set(product)
    client.invalidate(ProductService.method.listProducts, PublicCatalogService)
  }
}

export function productStatusColor(status: ProductStatus): 'warning' | 'success' | 'default' {
  switch (status) {
    case ProductStatus.DRAFT:
      return 'warning'
    case ProductStatus.PUBLISHED:
      return 'success'
    default:
      return 'default'
  }
}

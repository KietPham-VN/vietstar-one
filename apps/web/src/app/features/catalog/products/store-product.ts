import { inject } from '@angular/core'
import { create } from '@bufbuild/protobuf'
import { type Product, ProductStatus } from '@vietstar/api-client/catalog'
import { GetProductResponseSchema, ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { QueryClient, queryKey } from '../../../core/query/query-client'

/**
 * Stores a product returned by a mutation, so the next change is sent with the
 * new version at once, and marks product lists (staff and public) as stale.
 */
export function injectStoreProduct(): (product: Product | undefined) => Promise<void> {
  const client = inject(QueryClient)
  return async (product) => {
    if (product) {
      client.setData(queryKey(ProductService.method.getProduct, { productId: product.id }), create(GetProductResponseSchema, { product }))
    }
    await Promise.all([client.invalidateMethods(ProductService.method.listProducts), client.invalidateServices(PublicCatalogService)])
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

import { create } from '@bufbuild/protobuf'
import { createConnectQueryKey, useTransport } from '@connectrpc/connect-query'
import { useQueryClient } from '@tanstack/react-query'
import type { Product } from '@vietstar/api-client/catalog'
import { GetProductResponseSchema, ProductService } from '@vietstar/api-client/catalog/products'
import { PublicCatalogService } from '@vietstar/api-client/catalog/public'
import { useCallback } from 'react'
import { invalidateServices } from '../../../lib/invalidate'

/**
 * Stores a product returned by a mutation, so the next change is sent with the
 * new version at once, and marks product lists (staff and public) as stale.
 */
export function useStoreProduct(): (product: Product | undefined) => Promise<void> {
  const queryClient = useQueryClient()
  const transport = useTransport()
  return useCallback(
    async (product) => {
      if (product) {
        queryClient.setQueryData(
          createConnectQueryKey({
            schema: ProductService.method.getProduct,
            input: { productId: product.id },
            transport,
            cardinality: 'finite',
          }),
          create(GetProductResponseSchema, { product }),
        )
      }
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: createConnectQueryKey({ schema: ProductService.method.listProducts, cardinality: undefined }),
        }),
        invalidateServices(queryClient, PublicCatalogService),
      ])
    },
    [queryClient, transport],
  )
}

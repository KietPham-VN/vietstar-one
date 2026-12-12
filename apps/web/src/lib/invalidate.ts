import type { DescService } from '@bufbuild/protobuf'
import { createConnectQueryKey } from '@connectrpc/connect-query'
import type { QueryClient } from '@tanstack/react-query'

/** Marks every cached response of the given services as stale and refetches active ones. */
export async function invalidateServices(queryClient: QueryClient, ...services: DescService[]): Promise<void> {
  await Promise.all(
    services.map((schema) =>
      queryClient.invalidateQueries({ queryKey: createConnectQueryKey({ schema, cardinality: undefined }) }),
    ),
  )
}

import type { Transport } from '@connectrpc/connect'
import { createQueryOptions } from '@connectrpc/connect-query'
import { SystemService } from '@vietstar/api-client/system'

export function systemPingOptions(transport: Transport) {
  return {
    ...createQueryOptions(SystemService.method.ping, {}, { transport }),
    retry: false as const,
  }
}

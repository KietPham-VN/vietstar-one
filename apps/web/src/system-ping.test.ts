import { createRouterTransport } from '@connectrpc/connect'
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vite-plus/test'
import { SystemService } from '@vietstar/api-client/system'
import { systemPingOptions } from './system-ping'

describe('system ping', () => {
  it('uses the generated method and returns the server version', async () => {
    const transport = createRouterTransport((router) => {
      router.service(SystemService, { ping: () => ({ message: 'pong', version: '0.1.0' }) })
    })
    const query = new QueryClient()
    await expect(query.fetchQuery(systemPingOptions(transport))).resolves.toMatchObject({
      message: 'pong',
      version: '0.1.0',
    })
  })
})

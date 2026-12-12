import { createClient } from '@connectrpc/connect'
import { createGrpcWebTransport } from '@connectrpc/connect-web'
import { SystemService } from '@vietstar/api-client/system'

const baseUrl = process.argv[2] ?? 'http://localhost:5173'
const health = await fetch(new URL('/api/healthz', baseUrl), { signal: AbortSignal.timeout(5_000) })
if (!health.ok || (await health.text()) !== 'ok') {
  throw new Error('Axum health check failed')
}

const client = createClient(SystemService, createGrpcWebTransport({ baseUrl, defaultTimeoutMs: 5_000 }))
const { message, version } = await client.ping({})
if (message !== 'pong' || !version) throw new Error('Unexpected SystemService/Ping response')
console.log(`Axum health and gRPC-Web ping passed (server v${version}).`)

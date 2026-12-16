// Continuous synthetic traffic for the blue-green tests: $CONCURRENCY loops
// send API, gRPC-Web and page requests to $TARGET (Host $HOST) for
// $DURATION_MS, or until the file $STOP_FILE exists, and print one JSON
// summary: totals, every failure (non-2xx status, a gRPC status other than 0,
// or a transport error), the slowest answer, and how many answers each
// stand-in service gave (blue-green.tests.ps1; the real stack answers "other").
//
// PATHS=real targets a running DEMO instance (blue-green-rehearsal.ps1) instead
// of the stand-ins: readiness, the public catalog over gRPC-Web, a page.
import { existsSync } from 'node:fs'

const target = process.env.TARGET ?? 'http://127.0.0.1:8080'
const host = process.env.HOST ?? 'localhost'
const origin = process.env.ORIGIN ?? `https://${host}`
const duration = Number(process.env.DURATION_MS ?? 10000)
const concurrency = Number(process.env.CONCURRENCY ?? 8)
const stopFile = process.env.STOP_FILE
const grpcWeb: RequestInit = {
  method: 'POST',
  headers: { Host: host, 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1', Origin: origin },
  body: new Uint8Array(5),
}
const requests: [string, RequestInit][] = [
  [process.env.PATHS === 'real' ? '/api/readyz' : '/api/catalog', { headers: { Host: host } }],
  ['/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts', grpcWeb],
  ['/products', { headers: { Host: host } }],
]
const services: Record<string, number> = {}
const failures: { at: string; status?: number | string; error?: string; path: string }[] = []
let total = 0
let slowest = 0
const deadline = Date.now() + duration
const running = () => Date.now() < deadline && !(stopFile && existsSync(stopFile))

async function loop(offset: number) {
  for (let i = offset; running(); i++) {
    const [path, init] = requests[i % requests.length]
    total++
    const started = performance.now()
    try {
      const response = await fetch(target + path, init)
      const body = new TextDecoder('latin1').decode(await response.arrayBuffer())
      slowest = Math.max(slowest, performance.now() - started)
      const grpc = response.headers.get('grpc-status') ?? body.match(/grpc-status:\s*(\d+)/)?.[1]
      if (!response.ok) failures.push({ at: new Date().toISOString(), status: response.status, path })
      else if (grpc !== undefined && grpc !== null && grpc !== '0') failures.push({ at: new Date().toISOString(), status: `grpc ${grpc}`, path })
      else {
        let service = 'other'
        try {
          service = JSON.parse(body).service ?? 'other'
        } catch {}
        services[service] = (services[service] ?? 0) + 1
      }
    } catch (error) {
      failures.push({ at: new Date().toISOString(), error: String(error), path })
    }
  }
}
await Promise.all(Array.from({ length: concurrency }, (_, i) => loop(i)))
console.log(JSON.stringify({ total, failures, slowestMs: Math.round(slowest), services }))

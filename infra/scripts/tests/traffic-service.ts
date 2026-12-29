// Stand-in for one container of a blue-green slot in the traffic harness (traffic-harness.ps1): the server or the
// renderer ($ROLE) of slot $SLOT running release $RELEASE on $PORT. Every answer names its release and service in
// X-Stand-In-Release and X-Stand-In-Service, which the edge never sends itself, so the client can tell a slot's
// answer from the edge's fallback page and from another release.
//
//   web     any address             a page of about 2 kB that carries data-release
//   server  /api/readyz             200 when ready (503 with $MODE=unready)
//           /api/session            the session of the cookie sid=<id>.<signature>, 401 UNAUTHENTICATED otherwise; the
//                                   signature is of $SESSION_KEY, which every slot shares as the real slots share the database
//           /api/echo               the request headers it received
//           gRPC-Web POST           a data frame and a trailer frame with grpc-status 0
//           other /api addresses    JSON with kind, release, service and path
//
// $MODE=crash exits at once (a release that does not start). While the file $FAULT_DIR/fail-<role>-<slot> exists,
// every answer is 500: the release fails although it runs.
//
// Diagnostics, only with $TRACE_FILE (traffic-client.ts): one JSON line in that file for every request that carries
// X-Traffic-Id, written when the request arrives.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync } from 'node:fs'

const role = process.env.ROLE ?? 'server'
const slot = process.env.SLOT ?? 'blue'
const release = process.env.RELEASE ?? 'unknown'
const mode = process.env.MODE ?? 'ok'
const key = process.env.SESSION_KEY ?? ''
const service = `${role}-${slot}`
const traceFile = process.env.TRACE_FILE ?? ''
const faultFile = `${process.env.FAULT_DIR ?? '/test/ctl'}/fail-${service}`
const headers = { 'X-Stand-In-Release': release, 'X-Stand-In-Service': service }

if (mode === 'crash') {
  console.log(`${service} ${release} failed to start`)
  process.exit(1)
}

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers })
const sign = (id: string) => createHash('sha256').update(`${id}.${key}`).digest('hex').slice(0, 32)
const page = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Stand-in</title></head><body data-release="${release}" data-slot="${slot}"><main>${'<p>stand-in product</p>'.repeat(80)}</main></body></html>`

function grpcWeb(): Response {
  const trailer = new TextEncoder().encode('grpc-status:0\r\n')
  const body = new Uint8Array(5 + 5 + trailer.length)
  body[5] = 0x80
  body[9] = trailer.length
  body.set(trailer, 10)
  return new Response(body, { headers: { ...headers, 'Content-Type': 'application/grpc-web+proto' } })
}

function serve(request: Request): Response {
  const path = new URL(request.url).pathname
  const id = traceFile ? request.headers.get('x-traffic-id') : null
  if (id) appendFileSync(traceFile, JSON.stringify({ id, at: Date.now(), method: request.method, path }) + '\n')
  if (existsSync(faultFile)) return reply({ error: 'injected failure', release }, 500)
  if (role === 'web') return new Response(page, { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
  if ((request.headers.get('content-type') ?? '').startsWith('application/grpc-web')) return grpcWeb()
  if (path === '/api/readyz') return reply({ ready: mode !== 'unready', release, slot }, mode === 'unready' ? 503 : 200)
  if (path === '/api/echo') return reply({ kind: 'echo', release, headers: Object.fromEntries(request.headers) })
  if (path === '/api/session') {
    const [id = '', signature = ''] = (/(?:^|;\s*)sid=([^;]+)/.exec(request.headers.get('cookie') ?? '')?.[1] ?? '').split('.')
    if (!id || !key || signature !== sign(id)) return reply({ code: 'UNAUTHENTICATED', release }, 401)
    return reply({ kind: 'session', authenticated: true, session: id, release, service })
  }
  return reply({ kind: 'api', release, service, path })
}

Bun.serve({ port: Number(process.env.PORT ?? 8000), hostname: '0.0.0.0', idleTimeout: 30, fetch: serve })
console.log(`${service} ${release} ready`)

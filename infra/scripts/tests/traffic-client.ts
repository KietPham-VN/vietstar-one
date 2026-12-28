// Concurrent, classified traffic for the blue-green traffic harness (traffic-harness.ps1). $CONCURRENCY loops send
// page, API, gRPC-Web and session requests through the edge at $TARGET (Host $HOST), each about $PACE_MS apart, in
// the order the seed $SEED gives (scripts/perf/traffic.ts). Before every request a loop reads $PHASE_FILE, which the
// harness replaces atomically: the request counts in that phase, against the releases and the expected failures the
// phase declares, whenever it ends (a request in flight when a switch is announced may be answered by either side
// of it: releasesFor). The loops stop when the phase says so, or after $DURATION_MS at the latest.
// Prints "traffic started", then one ASCII JSON line: the counts of every phase and whether the time bound ended it.
//
// Diagnostics, only with $TRACE_FILE (the harness sets it under VIETSTAR_TRAFFIC_TRACE=1): every request carries
// X-Traffic-Id (<client>-<sequence>), which the stand-in that receives it writes down, and at most $TRACE_MAX
// requests get one JSON line in that file: when it started (epoch and this process's monotonic clock) and how long
// it took, its phase at the start and the phase when it ended, its class and the container that answered.
import { appendFileSync, readFileSync } from 'node:fs'
import { classify, emptyCount, record, releasesFor, schedule, type Answer, type Kind, type Phase, type PhaseCount } from '../../../scripts/perf/traffic.ts'

const target = process.env.TARGET!
const host = process.env.HOST!
const concurrency = Number(process.env.CONCURRENCY ?? 1)
const pace = Number(process.env.PACE_MS ?? 100)
const seed = Number(process.env.SEED ?? 1)
// Longer than the edge can hold a request for a slot that is down: 5 s of retries and one last 3 s connection attempt.
const timeout = Number(process.env.TIMEOUT_MS ?? 12_000)
const deadline = Date.now() + Number(process.env.DURATION_MS ?? 120_000)
const phaseFile = process.env.PHASE_FILE!
const session = process.env.SESSION_ID ?? ''
const cookie = process.env.SESSION_COOKIE ?? ''
const traceFile = process.env.TRACE_FILE ?? ''
const traceMax = Number(process.env.TRACE_MAX ?? 20_000)
let traced = 0

const requests: Record<Kind, { path: string; init: RequestInit }> = {
  page: { path: '/products', init: { headers: { Host: host, Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } } },
  api: { path: '/api/catalog/products', init: { headers: { Host: host, Accept: 'application/json' } } },
  'grpc-web': {
    path: '/vietstar.catalog.v1.PublicCatalogService/ListPublishedProducts',
    init: { method: 'POST', headers: { Host: host, 'Content-Type': 'application/grpc-web+proto', 'X-Grpc-Web': '1' }, body: new Uint8Array(5) },
  },
  session: { path: '/api/session', init: { headers: { Host: host, Accept: 'application/json', Cookie: cookie } } },
}

let phase: Phase = { name: 'warm-up', releases: [] }
function currentPhase(): Phase {
  try {
    phase = JSON.parse(readFileSync(phaseFile, 'utf8')) as Phase
  } catch {
    // The harness renames a complete file into place; a read that fails keeps the phase read last.
  }
  return phase
}

async function send(kind: Kind, id: string): Promise<Answer> {
  const answer: Answer = { status: 0, contentType: '', body: '', release: null, grpcStatus: null }
  const init = requests[kind].init
  const tracing = id ? { headers: { ...(init.headers as Record<string, string>), 'X-Traffic-Id': id } } : {}
  try {
    const response = await fetch(target + requests[kind].path, { ...init, ...tracing, redirect: 'manual', signal: AbortSignal.timeout(timeout) })
    answer.status = response.status
    answer.contentType = response.headers.get('content-type') ?? ''
    answer.release = response.headers.get('x-stand-in-release')
    answer.service = response.headers.get('x-stand-in-service')
    answer.body = new TextDecoder('latin1').decode(await response.arrayBuffer())
    answer.grpcStatus = response.headers.get('grpc-status') ?? /grpc-status:\s*(\d+)/.exec(answer.body)?.[1] ?? null
  } catch (error) {
    answer.error = error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'connection'
  }
  return answer
}

const counts: Record<string, PhaseCount> = {}
let bounded = false

async function loop(client: number) {
  const next = schedule(seed, client, pace)
  for (let sequence = 0; ; sequence++) {
    const now = currentPhase()
    if (now.stop) return
    if (Date.now() >= deadline) {
      bounded = true
      return
    }
    const step = next()
    const startedAt = Date.now()
    const started = performance.now()
    const id = traceFile ? `${client}-${sequence}` : ''
    const answer = await send(step.kind, id)
    const ms = performance.now() - started
    const ended = currentPhase()
    const outcome = classify(step.kind, answer, { releases: releasesFor(now, ended), path: requests[step.kind].path, session })
    record((counts[now.name] ??= emptyCount()), now, step.kind, outcome, answer, startedAt, ms)
    if (id && traced++ < traceMax) {
      const line = { id, kind: step.kind, startedAt, startMs: Number(started.toFixed(1)), ms: Number(ms.toFixed(1)), phase: now.name, phaseAtEnd: ended.name, outcome, status: answer.status, service: answer.service ?? null }
      appendFileSync(traceFile, JSON.stringify(line) + '\n')
    }
    await Bun.sleep(Math.max(0, step.gapMs - ms))
  }
}

console.log('traffic started')
await Promise.all(Array.from({ length: concurrency }, (_, client) => loop(client)))
console.log(JSON.stringify({ seed, concurrency, paceMs: pace, timeoutMs: timeout, bounded, phases: counts }))

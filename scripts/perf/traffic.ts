// Pure parts of the blue-green traffic harness (infra/scripts/tests/traffic-harness.ps1): what a request of each kind
// must bring back, how an answer is classified, which failures a phase declares as expected, and the seeded schedule
// of the client loops. No imports: the harness copies this file next to traffic-client.ts into the client container.

export const KINDS = ['page', 'api', 'grpc-web', 'session'] as const
export type Kind = (typeof KINDS)[number]

/** ok, http-<status>, connection, timeout, wrong-release, fallback (the edge's own page), invalid (a 2xx that is not the expected content). */
export type Outcome = string

/** What arrived for one request; status 0 with an error when nothing did. */
export interface Answer {
  status: number
  error?: 'timeout' | 'connection'
  contentType: string
  body: string
  /** The stand-in's X-Stand-In-Release header: only a slot sends it, never the edge. */
  release: string | null
  grpcStatus: string | null
  /** The stand-in's X-Stand-In-Service header (which container answered): diagnostics only. */
  service?: string | null
}

/**
 * One phase of a scenario, as the harness writes it for the client: the releases that may answer, and per request
 * kind (or '*') the failure classes the scenario expects there. 'http-*' allows every status. Nothing allowed
 * means every failure is unexpected.
 */
export interface Phase {
  name: string
  releases: string[]
  allow?: Partial<Record<Kind | '*', string[]>>
  stop?: boolean
}

export interface Expectation {
  releases: readonly string[]
  path: string
  session: string
}

const json = (body: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(body)
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Whether a 2xx answer of a slot is the content its kind promises, from the release it names. */
function valid(kind: Kind, answer: Answer, expected: Expectation): boolean {
  const release = answer.release
  if (kind === 'page') return answer.contentType.startsWith('text/html') && answer.body.includes(`data-release="${release}"`) && answer.body.includes('</html>')
  if (kind === 'grpc-web') return answer.contentType.startsWith('application/grpc-web') && answer.grpcStatus === '0'
  const data = json(answer.body)
  if (data?.release !== release || data.kind !== kind) return false
  return kind === 'api' ? data.path === expected.path : data.authenticated === true && data.session === expected.session
}

/** The class of one answer. A fallback page or an answer of the wrong slot is never counted as a success. */
export function classify(kind: Kind, answer: Answer, expected: Expectation): Outcome {
  if (answer.error) return answer.error
  const edgeAnswer = answer.release === null
  if (edgeAnswer && answer.status >= 502 && answer.status <= 504 && answer.contentType.startsWith('text/html') && answer.body.length > 0) return 'fallback'
  if (answer.status < 200 || answer.status > 299) return `http-${answer.status}`
  if (edgeAnswer) return 'invalid'
  if (!expected.releases.includes(answer.release!)) return 'wrong-release'
  return valid(kind, answer, expected) ? 'ok' : 'invalid'
}

/**
 * The releases that may answer a request sent in one phase that ended in another. A request counts, and is checked,
 * in the phase in which it was sent, with one exception: the harness announces a switch (the phase 'switch', with
 * both releases) just before the product changes the routing, so a request sent a moment earlier can reach the edge
 * after the change. Such a request, and only such a request, may be answered by either side of the switch. A
 * request sent in any other phase, the observation after a switch included, keeps the releases of its own phase.
 */
export function releasesFor(sent: Phase, ended: Phase): readonly string[] {
  if (ended.name !== 'switch' || sent.name === 'switch') return sent.releases
  return [...new Set([...sent.releases, ...ended.releases])]
}

/** Whether the phase declares this failure of this kind as expected. */
export function expected(phase: Phase, kind: Kind, outcome: Outcome): boolean {
  const allowed = [...(phase.allow?.[kind] ?? []), ...(phase.allow?.['*'] ?? [])]
  return allowed.includes(outcome) || (outcome.startsWith('http-') && allowed.includes('http-*'))
}

/** mulberry32: a small seeded generator, the same sequence on every machine. */
export function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export interface Step {
  kind: Kind
  /** Milliseconds from the start of this request to the start of the next: the pace, 50 % to 150 % of it. */
  gapMs: number
}

/** The schedule of one client loop: which kind it sends next and how long it waits, from the seed and its index alone. */
export function schedule(seed: number, client: number, paceMs: number): () => Step {
  const next = random(seed * 7919 + client * 104729 + 1)
  return () => ({ kind: KINDS[Math.floor(next() * KINDS.length)] ?? 'api', gapMs: Math.round(paceMs * (0.5 + next())) })
}

export interface PhaseCount {
  requests: number
  ok: number
  expected: Record<string, number>
  unexpected: Record<string, number>
  /** Milliseconds of every ok answer. */
  latencies: number[]
  /** Answers of each release, with the start of the first and the last request it answered (epoch ms). */
  releases: Record<string, { answers: number; first: number; last: number }>
  /** The first unexpected failures, for the report. */
  examples: { kind: Kind; outcome: Outcome; status: number; release: string | null; at: number; ms: number }[]
  /** Start of the first and of the last request of the phase (epoch ms). */
  first: number
  last: number
}

export const emptyCount = (): PhaseCount => ({ requests: 0, ok: 0, expected: {}, unexpected: {}, latencies: [], releases: {}, examples: [], first: 0, last: 0 })

/** Adds one classified request to its phase's count. */
export function record(count: PhaseCount, phase: Phase, kind: Kind, outcome: Outcome, answer: Answer, startedAt: number, ms: number): void {
  count.requests++
  // Requests are recorded as they end: the first one recorded is not always the one that started first.
  count.first = count.first ? Math.min(count.first, startedAt) : startedAt
  count.last = Math.max(count.last, startedAt)
  if (answer.release !== null) {
    const seen = (count.releases[answer.release] ??= { answers: 0, first: startedAt, last: startedAt })
    seen.answers++
    seen.first = Math.min(seen.first, startedAt)
    seen.last = Math.max(seen.last, startedAt)
  }
  if (outcome === 'ok') {
    count.ok++
    count.latencies.push(Number(ms.toFixed(1)))
    return
  }
  const bucket = expected(phase, kind, outcome) ? count.expected : count.unexpected
  bucket[outcome] = (bucket[outcome] ?? 0) + 1
  if (bucket === count.unexpected && count.examples.length < 5) count.examples.push({ kind, outcome, status: answer.status, release: answer.release, at: startedAt, ms: Math.round(ms) })
}

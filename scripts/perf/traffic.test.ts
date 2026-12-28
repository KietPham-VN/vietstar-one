import { expect, test } from 'bun:test'
import { classify, emptyCount, expected, random, record, releasesFor, schedule, type Answer, type Phase } from './traffic.ts'
import { markdown, overlapMs, result, sizeMiB, usage, type RawRun } from './traffic-report.ts'

const want = { releases: ['r1'], path: '/api/catalog/products', session: 's1' }
const from = (release: string | null, body: string, contentType = 'application/json', status = 200): Answer => ({ status, contentType, body, release, grpcStatus: null })
const api = (release: string) => from(release, JSON.stringify({ kind: 'api', release, path: '/api/catalog/products' }))
const page = (release: string) => from(release, `<html><body data-release="${release}"></body></html>`, 'text/html; charset=utf-8')

test('an answer is ok only with the content of its kind from an expected release', () => {
  expect(classify('api', api('r1'), want)).toBe('ok')
  expect(classify('page', page('r1'), want)).toBe('ok')
  expect(classify('grpc-web', { ...from('r1', '', 'application/grpc-web+proto'), grpcStatus: '0' }, want)).toBe('ok')
  expect(classify('session', from('r1', JSON.stringify({ kind: 'session', release: 'r1', authenticated: true, session: 's1' })), want)).toBe('ok')
})

test('a 200 that is not the expected content is invalid, not a success', () => {
  expect(classify('api', from('r1', JSON.stringify({ kind: 'api', release: 'r1', path: '/other' })), want)).toBe('invalid')
  expect(classify('api', from('r1', 'not json'), want)).toBe('invalid')
  expect(classify('api', from('r1', JSON.stringify({ kind: 'api', release: 'r2', path: want.path })), want)).toBe('invalid')
  expect(classify('page', from('r1', '<html><body data-release="r2"></body></html>', 'text/html'), want)).toBe('invalid')
  expect(classify('page', api('r1'), want)).toBe('invalid')
  expect(classify('grpc-web', { ...from('r1', '', 'application/grpc-web+proto'), grpcStatus: '14' }, want)).toBe('invalid')
  expect(classify('session', from('r1', JSON.stringify({ kind: 'session', release: 'r1', authenticated: true, session: 'other' })), want)).toBe('invalid')
  // A 200 without the stand-in's header did not come from a slot.
  expect(classify('api', from(null, JSON.stringify({ kind: 'api', path: want.path })), want)).toBe('invalid')
})

test('the wrong slot and the fallback page are classes of their own', () => {
  expect(classify('api', api('r2'), want)).toBe('wrong-release')
  expect(classify('page', page('r2'), want)).toBe('wrong-release')
  expect(classify('api', api('r2'), { ...want, releases: ['r1', 'r2'] })).toBe('ok')
  expect(classify('page', from(null, '<html>unavailable</html>', 'text/html; charset=utf-8', 502), want)).toBe('fallback')
  expect(classify('page', from(null, '<html>unavailable</html>', 'text/html; charset=utf-8', 504), want)).toBe('fallback')
  // The edge's bare status for a caller that is not a browser, and a failure the slot itself answered.
  expect(classify('api', from(null, '', '', 502), want)).toBe('http-502')
  expect(classify('page', from('r1', '<html>broken</html>', 'text/html', 503), want)).toBe('http-503')
  expect(classify('session', from('r1', '{"code":"UNAUTHENTICATED"}', 'application/json', 401), want)).toBe('http-401')
  expect(classify('api', from(null, '', '', 302), want)).toBe('http-302')
})

test('no answer is a timeout or a connection failure', () => {
  expect(classify('api', { ...from(null, ''), status: 0, error: 'timeout' }, want)).toBe('timeout')
  expect(classify('api', { ...from(null, ''), status: 0, error: 'connection' }, want)).toBe('connection')
})

test('a phase allows failures per kind, for every kind, or every status', () => {
  const phase: Phase = { name: 'outage', releases: ['r1'], allow: { page: ['fallback'], '*': ['timeout'], api: ['http-*'] } }
  expect(expected(phase, 'page', 'fallback')).toBe(true)
  expect(expected(phase, 'api', 'fallback')).toBe(false)
  expect(expected(phase, 'session', 'timeout')).toBe(true)
  expect(expected(phase, 'api', 'http-502')).toBe(true)
  expect(expected(phase, 'page', 'http-502')).toBe(false)
  expect(expected({ name: 'stable', releases: ['r1'] }, 'page', 'fallback')).toBe(false)
})

test('the schedule depends on the seed and the client alone', () => {
  const take = (seed: number, client: number) => {
    const next = schedule(seed, client, 100)
    return Array.from({ length: 50 }, () => next())
  }
  expect(take(7, 0)).toEqual(take(7, 0))
  expect(take(7, 0)).not.toEqual(take(7, 1))
  expect(take(7, 0)).not.toEqual(take(8, 0))
  const steps = take(7, 3)
  expect(new Set(steps.map((step) => step.kind)).size).toBe(4)
  expect(steps.every((step) => step.gapMs >= 50 && step.gapMs <= 150)).toBe(true)
  expect(random(1)()).toBe(random(1)())
})

test('a count keeps expected and unexpected failures apart', () => {
  const phase: Phase = { name: 'outage', releases: ['r1'], allow: { page: ['fallback'] } }
  const count = emptyCount()
  record(count, phase, 'api', 'ok', api('r1'), 1000, 4.26)
  record(count, phase, 'page', 'fallback', from(null, '<html></html>', 'text/html', 502), 1100, 5000)
  record(count, phase, 'api', 'http-502', from(null, '', '', 502), 1200, 5000)
  record(count, phase, 'api', 'wrong-release', api('r2'), 1300, 3)
  expect(count).toMatchObject({ requests: 4, ok: 1, expected: { fallback: 1 }, unexpected: { 'http-502': 1, 'wrong-release': 1 }, latencies: [4.3], first: 1000, last: 1300 })
  expect(count.releases).toEqual({ r1: { answers: 1, first: 1000, last: 1000 }, r2: { answers: 1, first: 1300, last: 1300 } })
  expect(count.examples.map((example) => example.outcome)).toEqual(['http-502', 'wrong-release'])
})

test('sizes read Podman and Docker units, and no reading stays unavailable', () => {
  expect(sizeMiB('2.634MB')).toBe(2.51)
  expect(sizeMiB('12.5MiB')).toBe(12.5)
  expect(sizeMiB('512kB')).toBe(0.49)
  expect(sizeMiB('1GiB')).toBe(1024)
  expect(sizeMiB('--')).toBeNull()
  const peak = usage(['a|0.69%|2.634MB / 100.7MB', 'a|3.10%|1.5MB / 100.7MB', 'b|0.00%|0B / 0B', 'c|--|-- / --', 'd|1.5%|12MiB / 128MiB', ''])
  expect(peak).toEqual({ a: { cpuPercent: 3.1, memoryMiB: 2.51 }, b: { cpuPercent: null, memoryMiB: null }, c: { cpuPercent: null, memoryMiB: null }, d: { cpuPercent: 1.5, memoryMiB: 12 } })
})

const run = (changes: Partial<RawRun> = {}): RawRun => {
  const stable = emptyCount()
  for (const [at, ms] of [[1000, 10], [1500, 20], [2000, 30], [3000, 40]] as const) record(stable, { name: 'stable', releases: ['r1'] }, 'api', 'ok', api('r1'), at, ms)
  const outage = emptyCount()
  record(outage, { name: 'outage', releases: ['r1'], allow: { page: ['fallback'] } }, 'page', 'fallback', from(null, '<html></html>', 'text/html', 502), 3500, 5000)
  return { scenario: 10, name: 'renderer stopped', mode: 'real', concurrency: 5, client: { bounded: false, phases: { stable, outage } }, timings: { recoveryMs: 1234 }, stats: ['x-caddy|1.00%|20MB / 128MB'], checks: [{ name: 'pages return', ok: true, detail: '' }], elapsedMs: 9000, error: null, ...changes }
}

test('expected failures are counted and do not fail the run', () => {
  const summary = result(run())
  expect(summary.verdict).toBe('pass')
  expect(summary.expected).toEqual({ fallback: 1 })
  expect(summary.load).toEqual({ requests: 5, errors: 1, perSecond: 1.6, p50: 20, p95: 40, p99: 40, max: 40 })
  expect(summary.phases.stable?.load.requests).toBe(4)
  expect(summary.containers).toEqual({ 'x-caddy': { cpuPercent: 1, memoryMiB: 19.07 } })
})

test('an unexpected failure, a failed check, an error, the time bound or a silent client fails the run', () => {
  const broken = run()
  record(broken.client!.phases.stable!, { name: 'stable', releases: ['r1'] }, 'api', 'http-502', from(null, '', '', 502), 3100, 5)
  expect(result(broken)).toMatchObject({ verdict: 'fail', reasons: ['1 unexpected http-502'], unexpected: { 'http-502': 1 } })
  expect(result(run({ checks: [{ name: 'preview', ok: false, detail: 'names a removed slot' }] })).reasons).toEqual(['preview: names a removed slot'])
  expect(result(run({ error: 'the deploy threw' })).reasons).toEqual(['the deploy threw'])
  expect(result(run({ client: { bounded: true, phases: {} } })).reasons).toEqual(['the time bound ended the traffic before the scenario did'])
  expect(result(run({ client: null })).reasons).toEqual(['the client reported nothing'])
  expect(result(run({ client: null, mode: 'simulated' })).verdict).toBe('pass')
})

test('the overlap is how long both releases answered', () => {
  const count = emptyCount()
  const phase: Phase = { name: 'switch', releases: ['r1', 'r2'] }
  record(count, phase, 'api', 'ok', api('r1'), 1000, 1)
  record(count, phase, 'api', 'ok', api('r2'), 1040, 1)
  record(count, phase, 'api', 'ok', api('r1'), 1090, 1)
  record(count, phase, 'api', 'ok', api('r2'), 2000, 1)
  expect(overlapMs(count)).toBe(50)
  expect(overlapMs(emptyCount())).toBe(0)
})

test('the table shows unavailable readings and timings as such, and lists the failures', () => {
  const text = markdown({ commit: 'abc' }, [result(run({ stats: ['x-web|0.00%|0B / 0B'] })), result(run({ scenario: 16, error: 'a | b', timings: { switchMs: 41.6, deploymentMs: 20500 } }))])
  expect(text).toContain('- commit: abc')
  expect(text).toContain('| 10 | renderer stopped | real | 5 | 5 | 4 | 1 fallback | 0 | 20 | 40 | 40 | 40 | 1.6 | n/a | n/a | n/a | 1.2 | PASS |')
  expect(text).toContain('| 20.5 | 42 | n/a | n/a | FAIL |')
  expect(text).toContain('- Scenario 16 (renderer stopped), 5 clients: a \\| b')
  expect(text).toContain('| 5 | x-web | unavailable | unavailable |')
  expect(text).toContain('not that no request can ever fail')
})

test('a request in flight when the switch is announced may be answered by either release, and no other request may', () => {
  const deployment: Phase = { name: 'deployment', releases: ['r1'] }
  const change: Phase = { name: 'switch', releases: ['r1', 'r2'] }
  const observation: Phase = { name: 'observation', releases: ['r2'] }
  // Sent while only r1 could answer, routed after the switch: the new release's answer is not a wrong release.
  expect(classify('api', api('r2'), { ...want, releases: releasesFor(deployment, change) })).toBe('ok')
  expect(classify('api', api('r1'), { ...want, releases: releasesFor(deployment, change) })).toBe('ok')
  expect(classify('api', api('r3'), { ...want, releases: releasesFor(deployment, change) })).toBe('wrong-release')
  // Sent and ended before the switch: the new release must not answer.
  expect(classify('api', api('r2'), { ...want, releases: releasesFor(deployment, deployment) })).toBe('wrong-release')
  // The observation stays strict, whenever the request ends and whatever came before it.
  expect(releasesFor(observation, observation)).toEqual(['r2'])
  expect(releasesFor(observation, { name: 'recovery', releases: ['r1'] })).toEqual(['r2'])
  expect(releasesFor(change, observation)).toEqual(['r1', 'r2'])
  expect(releasesFor({ name: 'baseline', releases: ['r1'] }, deployment)).toEqual(['r1'])
  expect(classify('api', api('r1'), { ...want, releases: releasesFor(observation, observation) })).toBe('wrong-release')
})

test('a phase starts with its earliest request, whichever ends first', () => {
  const count = emptyCount()
  const phase: Phase = { name: 'stable', releases: ['r1'] }
  // Started second, ended first: recorded first.
  record(count, phase, 'api', 'ok', api('r1'), 1100, 1)
  record(count, phase, 'api', 'ok', api('r1'), 1000, 500)
  expect(count).toMatchObject({ first: 1000, last: 1100 })
  expect(result({ ...run(), client: { bounded: false, phases: { stable: count } } }).load.perSecond).toBe(20)
})

test('switches that share a phase name are measured one by one', () => {
  const count = emptyCount()
  // Three deploys in a row (scenario 20): r1 to r2, r2 to r3, r3 to r4, all counted in the phase 'switch'.
  const answers: [string, number][] = [['r1', 1000], ['r2', 1030], ['r1', 1040], ['r2', 1100], ['r2', 5000], ['r3', 5010], ['r2', 5090], ['r3', 5200], ['r3', 9000], ['r4', 9020], ['r3', 9030], ['r4', 9100]]
  for (const [release, at] of answers) record(count, { name: 'switch', releases: ['r1', 'r2', 'r3', 'r4'] }, 'api', 'ok', api(release), at, 1)
  // 10 ms, 80 ms and 10 ms: the widest of them, not the intersection of all four releases (none).
  expect(overlapMs(count)).toBe(80)
})

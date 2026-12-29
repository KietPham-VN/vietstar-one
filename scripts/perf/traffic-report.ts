// Turns the raw result of the blue-green traffic harness (infra/scripts/tests/traffic-harness.ps1) into its verdicts:
//   bun scripts/perf/traffic-report.ts <raw.json> <output directory>
// writes traffic-results.json and traffic-results.md there. A run passes when no request failed in a way its phase
// did not declare, every check of the scenario held, and it ended inside its time bound. Expected failures are
// counted and shown, never hidden, and never fail a run.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { summarize, type LoadSummary } from './stats.ts'
import type { PhaseCount } from './traffic.ts'

export interface RawRun {
  scenario: number
  name: string
  /** real: on the disposable fixture; constructed: real fixture, with the interrupted state written by the harness; simulated: no runtime. */
  mode: string
  concurrency: number
  client: { bounded: boolean; phases: Record<string, PhaseCount> } | null
  /** Milliseconds, measured by the harness around the product's own functions; absent when the scenario has none. */
  timings: Record<string, number>
  /** Lines of the runtime's stats: name|CPU|memory usage / limit. */
  stats: string[]
  checks: { name: string; ok: boolean; detail: string }[]
  elapsedMs: number
  error: string | null
}

export interface Usage {
  cpuPercent: number | null
  memoryMiB: number | null
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits))

/** "25.1MB", "2.6MiB", "512kB" as MiB: Podman prints decimal units, Docker binary ones. Null when there is no reading. */
export function sizeMiB(text: string): number | null {
  const match = /^\s*([\d.]+)\s*([kKMGT]?)(i?)B\s*$/.exec(text)
  if (!match) return null
  const base = match[3] ? 1024 : 1000
  const power = ['', 'K', 'M', 'G', 'T'].indexOf((match[2] ?? '').toUpperCase())
  return round((Number(match[1]) * base ** power) / (1024 * 1024), 2)
}

/**
 * The peak of every container over the stats lines. A container that was not running reads "0B / 0B" on Podman and
 * "--" on Docker: that is no reading, so it stays null (unavailable) instead of becoming zero.
 */
export function usage(lines: readonly string[]): Record<string, Usage> {
  const peak: Record<string, Usage> = {}
  for (const line of lines) {
    const [name, cpu = '', memory = ''] = line.split('|')
    if (!name) continue
    const [used = '', limit = ''] = memory.split('/')
    const memoryMiB = sizeMiB(limit) ? sizeMiB(used) : null
    const cpuPercent = memoryMiB === null || !/^[\d.]+%$/.test(cpu.trim()) ? null : Number.parseFloat(cpu)
    const seen = (peak[name] ??= { cpuPercent: null, memoryMiB: null })
    if (cpuPercent !== null) seen.cpuPercent = Math.max(seen.cpuPercent ?? 0, cpuPercent)
    if (memoryMiB !== null) seen.memoryMiB = Math.max(seen.memoryMiB ?? 0, memoryMiB)
  }
  return peak
}

const add = (into: Record<string, number>, from: Record<string, number>) => {
  for (const [name, count] of Object.entries(from)) into[name] = (into[name] ?? 0) + count
}

/**
 * How long two releases answered requests that started in the same interval: the visible width of a switch. A
 * scenario with several switches counts them all in the one phase 'switch', so every pair of releases is measured
 * by itself and the widest is the result; releases that never answered side by side overlap by nothing.
 */
export function overlapMs(count: PhaseCount): number {
  const seen = Object.values(count.releases)
  let widest = 0
  for (const [index, one] of seen.entries()) {
    for (const other of seen.slice(index + 1)) widest = Math.max(widest, Math.min(one.last, other.last) - Math.max(one.first, other.first))
  }
  return widest
}

export interface RunResult extends Omit<RawRun, 'client' | 'stats'> {
  load: LoadSummary
  expected: Record<string, number>
  unexpected: Record<string, number>
  phases: Record<string, { requests: number; ok: number; expected: Record<string, number>; unexpected: Record<string, number>; overlapMs: number; load: LoadSummary }>
  examples: PhaseCount['examples']
  containers: Record<string, Usage>
  verdict: 'pass' | 'fail'
  reasons: string[]
}

export function result(run: RawRun): RunResult {
  const expected: Record<string, number> = {}
  const unexpected: Record<string, number> = {}
  const phases: RunResult['phases'] = {}
  const latencies: number[] = []
  const examples: PhaseCount['examples'] = []
  let first = 0
  let last = 0
  let failed = 0
  for (const [name, count] of Object.entries(run.client?.phases ?? {})) {
    add(expected, count.expected)
    add(unexpected, count.unexpected)
    // Not a spread: a long run holds more samples than a call takes arguments.
    for (const latency of count.latencies) latencies.push(latency)
    examples.push(...count.examples)
    first = first ? Math.min(first, count.first) : count.first
    last = Math.max(last, count.last)
    failed += count.requests - count.ok
    phases[name] = {
      requests: count.requests,
      ok: count.ok,
      expected: count.expected,
      unexpected: count.unexpected,
      overlapMs: overlapMs(count),
      load: summarize(count.latencies, count.requests - count.ok, count.last - count.first),
    }
  }
  const reasons = [
    ...Object.entries(unexpected).map(([outcome, count]) => `${count} unexpected ${outcome}`),
    ...run.checks.filter((check) => !check.ok).map((check) => `${check.name}: ${check.detail}`),
    ...(run.error ? [run.error] : []),
    ...(run.client?.bounded ? ['the time bound ended the traffic before the scenario did'] : []),
    ...(run.mode !== 'simulated' && !run.client ? ['the client reported nothing'] : []),
  ]
  const { scenario, name, mode, concurrency, timings, checks, elapsedMs, error } = run
  const load = summarize(latencies, failed, last - first)
  return { scenario, name, mode, concurrency, timings, checks, elapsedMs, error, load, expected, unexpected, phases, examples: examples.slice(0, 5), containers: usage(run.stats), verdict: reasons.length ? 'fail' : 'pass', reasons }
}

const classes = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([outcome, count]) => `${count} ${outcome}`)
    .join(', ') || '0'
const seconds = (ms: number | undefined) => (ms === undefined ? 'n/a' : (ms / 1000).toFixed(1))
const reading = (value: number | null) => (value === null ? 'unavailable' : String(value))
const cell = (text: string) => text.replaceAll('|', '\\|').replaceAll('\n', ' ')

export function markdown(meta: Record<string, unknown>, results: readonly RunResult[]): string {
  const lines = [
    '# Blue-green traffic harness',
    '',
    ...Object.entries(meta).map(([name, value]) => `- ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`),
    '',
    'Bounded runs on a stand-in fixture: they show what happened to these requests, not that no request can ever fail.',
    '',
    '| # | Scenario | Mode | Clients | Requests | OK | Expected failures | Unexpected failures | p50 ms | p95 ms | p99 ms | max ms | ok/s | Deploy s | Switch ms | Rollback s | Recovery s | Verdict |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|',
  ]
  for (const run of results) {
    const { load, timings } = run
    lines.push(
      `| ${run.scenario} | ${cell(run.name)} | ${run.mode} | ${run.concurrency} | ${load.requests} | ${load.requests - load.errors} | ${classes(run.expected)} | ${classes(run.unexpected)} | ${load.p50} | ${load.p95} | ${load.p99} | ${load.max} | ${load.perSecond} | ${seconds(timings.deploymentMs)} | ${timings.switchMs === undefined ? 'n/a' : Math.round(timings.switchMs)} | ${seconds(timings.rollbackMs)} | ${seconds(timings.recoveryMs)} | ${run.verdict.toUpperCase()} |`,
    )
  }
  const failures = results.filter((run) => run.verdict === 'fail')
  if (failures.length) {
    lines.push('', '## Failures', '')
    for (const run of failures) lines.push(`- Scenario ${run.scenario} (${run.name}), ${run.concurrency} clients: ${cell(run.reasons.join('; '))}`)
  }
  lines.push('', '## Fixture containers (peak of the samples)', '', '| Clients | Container | CPU % | Memory MiB |', '|---|---|---|---|')
  for (const concurrency of [...new Set(results.map((run) => run.concurrency))]) {
    const peak: Record<string, Usage> = {}
    for (const run of results.filter((candidate) => candidate.concurrency === concurrency)) {
      for (const [name, seen] of Object.entries(run.containers)) {
        const kept = (peak[name] ??= { cpuPercent: null, memoryMiB: null })
        if (seen.cpuPercent !== null) kept.cpuPercent = Math.max(kept.cpuPercent ?? 0, seen.cpuPercent)
        if (seen.memoryMiB !== null) kept.memoryMiB = Math.max(kept.memoryMiB ?? 0, seen.memoryMiB)
      }
    }
    const names = Object.keys(peak).sort((a, b) => a.localeCompare(b))
    if (!names.length) lines.push(`| ${concurrency} | (no container) | unavailable | unavailable |`)
    for (const name of names) lines.push(`| ${concurrency} | ${name} | ${reading(peak[name]!.cpuPercent)} | ${reading(peak[name]!.memoryMiB)} |`)
  }
  return `${lines.join('\n')}\n`
}

if (import.meta.main) {
  const [input, output] = process.argv.slice(2)
  if (!input || !output) throw new Error('usage: bun scripts/perf/traffic-report.ts <raw.json> <output directory>')
  const raw = JSON.parse(readFileSync(input, 'utf8')) as { meta: Record<string, unknown>; runs: RawRun[] }
  const results = raw.runs.map(result)
  mkdirSync(output, { recursive: true })
  writeFileSync(join(output, 'traffic-results.json'), `${JSON.stringify({ meta: raw.meta, results }, null, 2)}\n`)
  writeFileSync(join(output, 'traffic-results.md'), markdown(raw.meta, results))
  console.log(join(output, 'traffic-results.md'))
}

// Pure helpers of the performance baseline (scripts/perf/baseline.ts): percentiles, the summary of one load
// phase, Docker's size and percentage notation, and the cgroup CPU counters.

export interface LoadSummary {
  requests: number
  errors: number
  perSecond: number
  p50: number
  p95: number
  p99: number
  max: number
}

/** The nearest-rank percentile of an ascending list; 0 for an empty one. */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0
  const rank = Math.ceil((p / 100) * sorted.length)
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1] ?? 0
}

const round = (value: number, digits = 1) => Number(value.toFixed(digits))

/** Latencies in milliseconds over a phase that lasted `elapsedMs`. */
export function summarize(latencies: readonly number[], errors: number, elapsedMs: number): LoadSummary {
  const sorted = [...latencies].sort((a, b) => a - b)
  return {
    requests: sorted.length + errors,
    errors,
    perSecond: elapsedMs > 0 ? round((sorted.length / elapsedMs) * 1000) : 0,
    p50: round(percentile(sorted, 50)),
    p95: round(percentile(sorted, 95)),
    p99: round(percentile(sorted, 99)),
    max: round(sorted.at(-1) ?? 0),
  }
}

/** "12.5MiB / 256MiB" or "1.2GiB" as MiB (docker stats). */
export function mebibytes(text: string): number {
  // The first size of the text: its leading number, then the first unit letter after it.
  const first = (text.split('/')[0] ?? '').trim()
  const amount = Number.parseFloat(first)
  const unit = /[KMGB]/i.exec(first)?.[0].toUpperCase()
  if (Number.isNaN(amount) || unit === undefined) return 0
  const factor = unit === 'G' ? 1024 : unit === 'M' ? 1 : unit === 'K' ? 1 / 1024 : 1 / (1024 * 1024)
  return round(amount * factor)
}

export interface CpuCounters {
  usageSeconds: number
  periods: number
  throttledPeriods: number
  throttledSeconds: number
}

/** The counters of a cgroup v2 `cpu.stat` file. */
export function cpuCounters(text: string): CpuCounters {
  const value = (name: string) => Number(new RegExp(`^${name} (\\d+)`, 'm').exec(text)?.[1] ?? 0)
  return {
    usageSeconds: value('usage_usec') / 1e6,
    periods: value('nr_periods'),
    throttledPeriods: value('nr_throttled'),
    throttledSeconds: value('throttled_usec') / 1e6,
  }
}

export function cpuDelta(before: CpuCounters, after: CpuCounters): CpuCounters {
  return {
    usageSeconds: round(after.usageSeconds - before.usageSeconds, 3),
    periods: after.periods - before.periods,
    throttledPeriods: after.throttledPeriods - before.throttledPeriods,
    throttledSeconds: round(after.throttledSeconds - before.throttledSeconds, 3),
  }
}

/** The change from `before` to `after` in percent, negative when it fell; undefined when there is no base. */
export function percentChange(before: number, after: number): number | undefined {
  return before === 0 ? undefined : round(((after - before) / before) * 100)
}

export interface TimedCall {
  ok: boolean
  bytes: number
  /** Time spent preparing the call, which belongs in neither its latency nor the measured interval. */
  setUpMs: number
}

/**
 * Runs `setUp` and then `call`, and reports how long the set-up took. A rejection of either is a failed call that
 * still carries the set-up time, so that an error does not leave preparation in the throughput interval.
 */
export async function afterSetUp(setUp: () => Promise<void>, call: () => Promise<{ ok: boolean; bytes: number }>, now: () => number = () => performance.now()): Promise<TimedCall> {
  const started = now()
  let setUpMs: number | undefined
  try {
    await setUp()
    setUpMs = now() - started
    return { ...(await call()), setUpMs }
  } catch {
    return { ok: false, bytes: 0, setUpMs: setUpMs ?? now() - started }
  }
}

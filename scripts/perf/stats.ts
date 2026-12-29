// Pure helpers of the performance baseline (scripts/perf/baseline.ts): percentiles, the summary of one load
// phase, the size and percentage notation of Docker's and Podman's stats, and the cgroup CPU counters. A reading
// that an engine does not give, or gives in a form these do not know, is undefined or null: never zero.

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

const BYTES: Record<string, number> = { '': 1, K: 1e3, M: 1e6, G: 1e9, T: 1e12, KI: 1024, MI: 1024 ** 2, GI: 1024 ** 3, TI: 1024 ** 4 }

/**
 * The first size of "12.5MiB / 256MiB" (docker stats) or "299kB / 67.11MB" (podman stats) as MiB. Docker counts in
 * binary units and writes them KiB, MiB, GiB; Podman's MemUsage counts in decimal ones and writes kB, MB, GB
 * (67.11MB is a 64 MiB limit). Undefined for anything else, such as the "--" of a stopped container.
 */
export function mebibytes(text: string): number | undefined {
  const size = /^\s*(\d+(?:\.\d+)?)\s*([KMGT]i?)?B(?![A-Za-z])/i.exec(text.split('/')[0] ?? '')
  const factor = BYTES[(size?.[2] ?? '').toUpperCase()]
  return size && factor !== undefined ? round((Number(size[1]) * factor) / (1024 * 1024)) : undefined
}

/** "12.34%" as a number; undefined for anything else, such as "--". */
export function percent(text: string): number | undefined {
  const value = /^\s*(\d+(?:\.\d+)?)%\s*$/.exec(text)?.[1]
  return value === undefined ? undefined : Number(value)
}

/** CPU and memory of one container; null is a reading the engine did not give. */
export interface Usage { cpuPercent: number | null; memoryMiB: number | null }

/** One line of `stats --format '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'`, of either engine, for a container of the instance. */
export function usageLine(line: string, prefix: string): [role: string, usage: Usage] | undefined {
  const [name, cpu, memory] = line.trim().split('\t')
  if (!name?.startsWith(`${prefix}-`)) return undefined
  return [name.slice(prefix.length + 1), { cpuPercent: percent(cpu ?? '') ?? null, memoryMiB: mebibytes(memory ?? '') ?? null }]
}

/** The peak and the mean of each reading over the samples that have it; null when none has. */
export function usageSummary(samples: readonly Usage[], digits = 1): { peak: Usage; mean: Usage } {
  const of = (key: keyof Usage) => samples.map((sample) => sample[key]).filter((value) => value !== null)
  const peak = (values: number[]) => (values.length ? values.reduce((highest, value) => Math.max(highest, value), Number.NEGATIVE_INFINITY) : null)
  const mean = (values: number[]) => (values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length, digits) : null)
  return { peak: { cpuPercent: peak(of('cpuPercent')), memoryMiB: peak(of('memoryMiB')) }, mean: { cpuPercent: mean(of('cpuPercent')), memoryMiB: mean(of('memoryMiB')) } }
}

export interface CpuCounters {
  usageSeconds: number
  /** Null without the cgroup's CPU controller (no CPU limit can apply then, and nothing is throttled). */
  periods: number | null
  throttledPeriods: number | null
  throttledSeconds: number | null
}

/** The counters of a cgroup v2 `cpu.stat` file; undefined when the text is not one (the file could not be read). */
export function cpuCounters(text: string): CpuCounters | undefined {
  const value = (name: string) => {
    const found = new RegExp(`^${name} (\\d+)`, 'm').exec(text)?.[1]
    return found === undefined ? null : Number(found)
  }
  const usage = value('usage_usec')
  const throttled = value('throttled_usec')
  if (usage === null) return undefined
  return { usageSeconds: usage / 1e6, periods: value('nr_periods'), throttledPeriods: value('nr_throttled'), throttledSeconds: throttled === null ? null : throttled / 1e6 }
}

/** The change between two readings; undefined when either is missing, null for a counter either lacks. */
export function cpuDelta(before: CpuCounters | undefined, after: CpuCounters | undefined): CpuCounters | undefined {
  if (!before || !after) return undefined
  const change = (from: number | null, to: number | null, digits?: number) => (from === null || to === null ? null : digits === undefined ? to - from : round(to - from, digits))
  return {
    usageSeconds: round(after.usageSeconds - before.usageSeconds, 3),
    periods: change(before.periods, after.periods),
    throttledPeriods: change(before.throttledPeriods, after.throttledPeriods),
    throttledSeconds: change(before.throttledSeconds, after.throttledSeconds, 3),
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

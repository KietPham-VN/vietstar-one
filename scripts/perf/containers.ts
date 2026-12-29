// Readings of one named candidate instance for the performance scripts, from the engine that holds it (Docker or
// rootless Podman, runtime.ts): CPU and memory of its containers, their cgroup CPU counters, their limits, and
// one-line queries inside its PostgreSQL container. A reading the engine does not give is null, never zero.
import { execFile, execFileSync } from 'node:child_process'
import { engineOf } from './runtime.ts'
import { cpuCounters, usageLine, usageSummary, type CpuCounters, type Usage } from './stats.ts'

export type { Usage }
/** Zero is the engine's "no limit"; null is a limit it did not report. */
export interface Limit { cpus: number | null; memoryMiB: number | null }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The instance's containers are named `<prefix>-<role>`; only a named candidate instance is ever measured. */
export function instance(prefix: string) {
  if (!/^vietstar-candidate-[a-z0-9]+$/.test(prefix)) throw new Error('PERF_PREFIX must name a named candidate instance, never the shared stack, DEV or DEMO')

  const engine = engineOf(prefix)

  // S4036 (a command found through PATH) is a false positive at the two calls below: this is an operator's tool on a
  // developer machine, and the engine's CLI it must drive is the operator's own, which has no fixed path across
  // Windows, macOS and Linux. Nothing here runs in the application or in CI.
  function docker(args: string[]): string {
    try {
      return execFileSync(engine.executable, [...engine.args, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) // NOSONAR
    } catch {
      return ''
    }
  }

  /** The engine without blocking the event loop: the load loops keep their timing while a sample is taken. */
  function dockerLater(args: string[]): Promise<string> {
    return new Promise((resolve) => execFile(engine.executable, [...engine.args, ...args], { encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : stdout))) // NOSONAR
  }

  async function stats(): Promise<Record<string, Usage>> {
    const usage: Record<string, Usage> = {}
    // Both engines know these three fields; each writes sizes its own way (stats.ts).
    for (const line of (await dockerLater(['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'])).split('\n')) {
      const row = usageLine(line, prefix)
      if (row) usage[row[0]] = row[1]
    }
    return usage
  }

  /** Samples the engine's stats until `stop` is called; returns each container's peak and mean. */
  function watch(): () => Promise<{ peak: Record<string, Usage>; mean: Record<string, Usage> }> {
    let running = true
    const samples: Record<string, Usage[]> = {}
    const loop = (async () => {
      while (running) {
        for (const [name, usage] of Object.entries(await stats())) (samples[name] ??= []).push(usage)
        await sleep(200)
      }
    })()
    return async () => {
      running = false
      await loop
      const summaries = Object.entries(samples).map(([name, taken]) => [name, usageSummary(taken)] as const)
      return { peak: Object.fromEntries(summaries.map(([name, summary]) => [name, summary.peak])), mean: Object.fromEntries(summaries.map(([name, summary]) => [name, summary.mean])) }
    }
  }

  /** The cgroup CPU counters (CPU time, periods, throttled periods) of the named containers. */
  function cgroups(names: readonly string[]): Record<string, CpuCounters | undefined> {
    return Object.fromEntries(names.map((name) => [name, cpuCounters(docker(['exec', `${prefix}-${name}`, 'cat', '/sys/fs/cgroup/cpu.stat']))]))
  }

  /** The same without blocking the event loop, for readings taken while load is running. */
  async function cgroupsLater(names: readonly string[]): Promise<Record<string, CpuCounters | undefined>> {
    const read = await Promise.all(names.map((name) => dockerLater(['exec', `${prefix}-${name}`, 'cat', '/sys/fs/cgroup/cpu.stat'])))
    return Object.fromEntries(names.map((name, at) => [name, cpuCounters(read[at] ?? '')]))
  }

  function limits(): Record<string, Limit> {
    const result: Record<string, Limit> = {}
    const names = docker(['ps', '--filter', `label=io.vietstar-one.instance=${prefix}`, '--format', '{{.Names}}']).split('\n').filter(Boolean)
    for (const name of names) {
      const [cpus, memory] = docker(['inspect', '--format', '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}', name]).trim().split(' ')
      result[name.slice(prefix.length + 1)] = { cpus: amount(cpus, 1e9), memoryMiB: amount(memory, 1024 * 1024) }
    }
    return result
  }

  /** One statement on the application database, answered as unaligned text; the password stays inside the container. */
  function query(statement: string): string[] {
    if (/["$`\\]/.test(statement)) throw new Error('the statement is passed to a shell inside double quotes')
    const script = `PGPASSWORD="$(cat "$POSTGRES_PASSWORD_FILE")" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qAtc "${statement}"`
    return ['exec', `${prefix}-postgres`, 'sh', '-c', script]
  }
  const sql = (statement: string) => docker(query(statement)).trim()
  /** The same without blocking the event loop, for readings taken while load is running. */
  const sqlLater = async (statement: string) => (await dockerLater(query(statement))).trim()

  return { engine, docker, stats, watch, cgroups, cgroupsLater, limits, sql, sqlLater }
}

/** A whole number the engine printed, in the given unit; null when it printed none. */
const amount = (text: string | undefined, unit: number) => (text !== undefined && /^\d+$/.test(text) ? Number(text) / unit : null)

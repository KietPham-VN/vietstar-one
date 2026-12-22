// Docker readings of one named candidate instance for the performance scripts: CPU and memory of its containers,
// their cgroup CPU counters, their limits, and one-line queries inside its PostgreSQL container.
import { execFile, execFileSync } from 'node:child_process'
import { cpuCounters, mebibytes, type CpuCounters } from './stats.ts'

export interface Usage { cpuPercent: number; memoryMiB: number }
export interface Limit { cpus: number; memoryMiB: number }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The instance's containers are named `<prefix>-<role>`; only a named candidate instance is ever measured. */
export function instance(prefix: string) {
  if (!/^vietstar-candidate-[a-z0-9]+$/.test(prefix)) throw new Error('PERF_PREFIX must name a named candidate instance, never the shared stack, DEV or DEMO')

  // S4036 (a command found through PATH) is a false positive at the two calls below: this is an operator's tool on a
  // developer machine, and the Docker CLI it must drive is the operator's own, which has no fixed path across
  // Windows, macOS and Linux. Nothing here runs in the application or in CI.
  function docker(args: string[]): string {
    try {
      return execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) // NOSONAR
    } catch {
      return ''
    }
  }

  /** Docker without blocking the event loop: the load loops keep their timing while a sample is taken. */
  function dockerLater(args: string[]): Promise<string> {
    return new Promise((resolve) => execFile('docker', args, { encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : stdout))) // NOSONAR
  }

  async function stats(): Promise<Record<string, Usage>> {
    const usage: Record<string, Usage> = {}
    for (const line of (await dockerLater(['stats', '--no-stream', '--format', '{{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}'])).split('\n')) {
      const [name, cpu, memory] = line.split('\t')
      if (name?.startsWith(`${prefix}-`) && cpu && memory) usage[name.slice(prefix.length + 1)] = { cpuPercent: Number.parseFloat(cpu), memoryMiB: mebibytes(memory) }
    }
    return usage
  }

  /** Samples docker stats until `stop` is called; returns each container's peak and mean. */
  function watch(): () => Promise<{ peak: Record<string, Usage>; mean: Record<string, Usage> }> {
    let running = true
    const peak: Record<string, Usage> = {}
    const sum: Record<string, Usage & { samples: number }> = {}
    const loop = (async () => {
      while (running) {
        for (const [name, usage] of Object.entries(await stats())) {
          const seen = peak[name] ?? { cpuPercent: 0, memoryMiB: 0 }
          peak[name] = { cpuPercent: Math.max(seen.cpuPercent, usage.cpuPercent), memoryMiB: Math.max(seen.memoryMiB, usage.memoryMiB) }
          const total = sum[name] ?? { cpuPercent: 0, memoryMiB: 0, samples: 0 }
          sum[name] = { cpuPercent: total.cpuPercent + usage.cpuPercent, memoryMiB: total.memoryMiB + usage.memoryMiB, samples: total.samples + 1 }
        }
        await sleep(200)
      }
    })()
    return async () => {
      running = false
      await loop
      const mean = Object.fromEntries(
        Object.entries(sum).map(([name, total]) => [name, { cpuPercent: round(total.cpuPercent / total.samples), memoryMiB: round(total.memoryMiB / total.samples) }]),
      )
      return { peak, mean }
    }
  }

  /** The cgroup CPU counters (CPU time, periods, throttled periods) of the named containers. */
  function cgroups(names: readonly string[]): Record<string, CpuCounters> {
    return Object.fromEntries(names.map((name) => [name, cpuCounters(docker(['exec', `${prefix}-${name}`, 'cat', '/sys/fs/cgroup/cpu.stat']))]))
  }

  /** The same without blocking the event loop, for readings taken while load is running. */
  async function cgroupsLater(names: readonly string[]): Promise<Record<string, CpuCounters>> {
    const read = await Promise.all(names.map((name) => dockerLater(['exec', `${prefix}-${name}`, 'cat', '/sys/fs/cgroup/cpu.stat'])))
    return Object.fromEntries(names.map((name, at) => [name, cpuCounters(read[at] ?? '')]))
  }

  function limits(): Record<string, Limit> {
    const result: Record<string, Limit> = {}
    const names = docker(['ps', '--filter', `label=io.vietstar-one.instance=${prefix}`, '--format', '{{.Names}}']).split('\n').filter(Boolean)
    for (const name of names) {
      const [cpus, memory] = docker(['inspect', '--format', '{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}}', name]).trim().split(' ')
      result[name.slice(prefix.length + 1)] = { cpus: Number(cpus) / 1e9, memoryMiB: Number(memory) / (1024 * 1024) }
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

  return { docker, stats, watch, cgroups, cgroupsLater, limits, sql, sqlLater }
}

const round = (value: number) => Math.round(value * 10) / 10

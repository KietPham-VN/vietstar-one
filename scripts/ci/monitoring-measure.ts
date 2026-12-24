// Measures what the monitoring stack costs beside a candidate stack: memory and processor use of every part, what it
// stores, and the latency of the same paced load without it, with it, and with its collector gone. It prints a Markdown
// report; the numbers hold for the machine that ran it (docs/infrastructure/monitoring.md, "What it costs").
//   candidate.ps1 up (without -Telemetry), then: VIETSTAR_MONITORING_STATE_DIR=<new directory> bun scripts/ci/monitoring-measure.ts
// PHASE_SECONDS sets the length of each phase (45); a soak test uses hours. It leaves the stack running, with telemetry on.
import { appendFileSync } from 'node:fs'
import { cpus, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import images from '../../infra/config/images.json'
import { command, docker } from './live'

const ROOT = resolve(import.meta.dir, '../..')
const WATCHED = process.env.VIETSTAR_CANDIDATE_INSTANCE ? `vietstar-candidate-${process.env.VIETSTAR_CANDIDATE_INSTANCE}` : 'vietstar-candidate'
const PREFIX = `vietstar-one-monitoring-${WATCHED.replace('vietstar-', '')}`
const SECONDS = Number(process.env.PHASE_SECONDS ?? 45)
const script = (name: string, ...args: string[]) => command(['pwsh', '-NoProfile', '-File', `infra/scripts/${name}.ps1`, ...args], { cwd: ROOT })
const monitoring = (action: string) => script('monitoring', action, '-Watch', WATCHED)

interface Load {
  total: number
  failures: unknown[]
  p50Ms: number
  p95Ms: number
  p99Ms: number
}
/** Four visitors, each asking ten times a second. */
async function load(seconds = SECONDS): Promise<Load> {
  const file = join(ROOT, 'infra/scripts/tests/load-client.ts').replaceAll('\\', '/')
  const settings = { TARGET: `http://${WATCHED}-caddy:8080`, HOST: 'localhost', ORIGIN: process.env.E2E_BASE_URL ?? 'https://candidate.vietstar.test:18443', PATHS: 'real', CONCURRENCY: '4', PACE_MS: '100', DURATION_MS: String(seconds * 1000) }
  const options = Object.entries(settings).flatMap(([name, value]) => ['-e', `${name}=${value}`])
  return JSON.parse(await docker(['run', '--rm', '--network', `${WATCHED}-network`, ...options, '-v', `${file}:/load.ts:ro`, images.bun, 'bun', '/load.ts'])) as Load
}

type Usage = Map<string, { memory: number[]; processor: number[] }>
const UNITS: Record<string, number> = { B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 }
const megabytes = (value: string) => Number.parseFloat(value) * (UNITS[value.replace(/[\d.\s]/g, '')] ?? Number.NaN)

/** Samples `docker stats` until the work is done. */
async function sample(work: Promise<unknown>): Promise<Usage> {
  const usage: Usage = new Map()
  let running = true
  const finished = work.finally(() => (running = false))
  while (running) {
    const names = (await docker(['ps', '--filter', `label=io.vietstar-one.instance=${PREFIX}`, '--filter', 'status=running', '--format', '{{.Names}}'])).split('\n').filter(Boolean)
    // Without names, docker stats would list every container of the machine.
    if (!names.length) {
      await Bun.sleep(500)
      continue
    }
    for (const line of (await docker(['stats', '--no-stream', '--format', '{{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}', ...names])).split('\n').filter(Boolean)) {
      const [name, memory, processor] = line.split('\t')
      const entry = usage.get(name) ?? { memory: [], processor: [] }
      entry.memory.push(megabytes(memory.split('/')[0].trim()))
      entry.processor.push(Number.parseFloat(processor))
      usage.set(name, entry)
    }
    await Bun.sleep(1000)
  }
  await finished
  return usage
}

/** What the stores took in so far, from their own counters; the volumes' size from the files. */
async function stored() {
  const ask = `const get = async (url, name) => (await (await fetch(url + '/metrics')).text()).split('\\n').filter((l) => l.startsWith(name)).reduce((sum, l) => sum + Number(l.split(' ').at(-1)), 0)
    console.log(JSON.stringify({ samples: await get('http://prometheus:9090', 'prometheus_tsdb_head_samples_appended_total'), series: await get('http://prometheus:9090', 'prometheus_tsdb_head_series '), logBytes: await get('http://loki:3100', 'loki_distributor_bytes_received_total'), traceBytes: await get('http://tempo:3200', 'tempo_distributor_bytes_received_total') }))`
  const counters = JSON.parse(await docker(['run', '--rm', '--network', `${PREFIX}-network`, images.bun, 'bun', '-e', ask])) as { samples: number; series: number; logBytes: number; traceBytes: number }
  const stores = ['prometheus', 'loki', 'tempo', 'grafana', 'alertmanager', 'alloy']
  const mounts = stores.flatMap((name) => ['-v', `${PREFIX}-${name}:/data/${name}:ro`])
  const sizes = await docker(['run', '--rm', '--user', '0', ...mounts, '--entrypoint', 'du', images.bun, '-sk', ...stores.map((name) => `/data/${name}`)])
  return { at: Date.now(), ...counters, sizes }
}

const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
const memory = (usage: Usage, name: string) => Math.max(...(usage.get(name)?.memory ?? [Number.NaN])).toFixed(0)
const processor = (usage: Usage, name: string) => average(usage.get(name)?.processor ?? [Number.NaN]).toFixed(1)
const total = (usage: Usage) => [...usage.values()].reduce((sum, { memory: values }) => sum + Math.max(...values), 0).toFixed(0)

await load(15) // Warms the application up; not counted.
const without = [await load()]
await script('candidate', 'up', '-Telemetry')
const startup = await sample(monitoring('up'))
await load(15)
const start = await stored()
const idle = await sample(Bun.sleep(SECONDS * 1000))
const afterIdle = await stored()
const loaded: Load[] = []
const busy = await sample(load().then((result) => loaded.push(result)))
const afterLoad = await stored()
await docker(['stop', `${PREFIX}-alloy`])
await load(5)
const unavailable = await load()
await docker(['start', `${PREFIX}-alloy`])
loaded.push(await load())
// The second run without monitoring: neither telemetry nor any of its containers.
await script('candidate', 'up')
const containers = (await docker(['ps', '--filter', `label=io.vietstar-one.instance=${PREFIX}`, '--format', '{{.Names}}'])).split('\n').filter(Boolean)
await docker(['stop', ...containers])
await load(15)
without.push(await load())
await docker(['start', ...containers])
await script('candidate', 'up', '-Telemetry')

const parts = [...new Set([...idle.keys(), ...busy.keys()])].sort((a, b) => a.localeCompare(b))
const latency = (name: string, { total: requests, failures, p50Ms, p95Ms, p99Ms }: Load) => `| ${name} | ${requests} | ${failures.length} | ${p50Ms} | ${p95Ms} | ${p99Ms} |`
const daily = (from: typeof start, to: typeof start, key: 'samples' | 'logBytes' | 'traceBytes') => ((to[key] - from[key]) / (to.at - from.at)) * 86_400_000
const millions = (value: number) => (value / 1e6).toFixed(1)
const report = `## What the monitoring stack costs

${cpus().length} processors, ${(totalmem() / 1024 ** 3).toFixed(0)} GB of memory, phases of ${SECONDS} s.

| Part | Memory at start-up, MiB (max) | idle | under load | Processor idle, % of one | under load |
|---|---|---|---|---|---|
${parts.map((name) => `| ${name.replace(`${PREFIX}-`, '')} | ${memory(startup, name)} | ${memory(idle, name)} | ${memory(busy, name)} | ${processor(idle, name)} | ${processor(busy, name)} |`).join('\n')}
| together | ${total(startup)} | ${total(idle)} | ${total(busy)} | | |

| Load | Requests | Failed | p50 ms | p95 ms | p99 ms |
|---|---|---|---|---|---|
${[...without.map((l) => latency('without monitoring', l)), ...loaded.map((l) => latency('with monitoring', l)), latency('collector stopped', unavailable)].join('\n')}

| Taken in per day at this rate | idle | under load |
|---|---|---|
| Prometheus samples, million | ${millions(daily(start, afterIdle, 'samples'))} | ${millions(daily(afterIdle, afterLoad, 'samples'))} |
| Logs, MB before compression | ${millions(daily(start, afterIdle, 'logBytes'))} | ${millions(daily(afterIdle, afterLoad, 'logBytes'))} |
| Traces, MB before compression | ${millions(daily(start, afterIdle, 'traceBytes'))} | ${millions(daily(afterIdle, afterLoad, 'traceBytes'))} |

${afterLoad.series} series in Prometheus. Requests while under load: ${loaded[0].total}.

Volumes in KiB, before and after:

\`\`\`text
${start.sizes}
${afterLoad.sizes}\`\`\`
`
console.log(report)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report)

// What the checks against running containers share (alert-delivery.ts, monitoring-live.ts, monitoring-measure.ts).
import { resolve } from 'node:path'
import pins from '../../infra/config/images.json'

/**
 * The engine of these checks: the one VIETSTAR_CONTAINER_RUNTIME names, else Docker where its CLI is (CI has both),
 * else rootless Podman, run as the operator scripts run it.
 */
export function selectEngine(choice: string | undefined, hasDocker: boolean): readonly string[] {
  const wanted = (choice || 'auto').toLowerCase()
  if (!['auto', 'docker', 'podman'].includes(wanted)) throw new Error('Set VIETSTAR_CONTAINER_RUNTIME to auto, docker or podman.')
  return wanted === 'podman' || (wanted === 'auto' && !hasDocker) ? ['podman', '--remote=false'] : ['docker']
}
let engine = selectEngine(process.env.VIETSTAR_CONTAINER_RUNTIME, Boolean(Bun.which('docker')))

/** An image as the engine must be given it: Podman resolves a name without a registry by the host's own policy. */
export function qualified(image: string, by: readonly string[]): string {
  const [first, ...rest] = image.split('/')
  if (by[0] !== 'podman' || (rest.length && /[.:]|^localhost$/.test(first))) return image
  return rest.length ? `docker.io/${image}` : `docker.io/library/${image}`
}
const pinned = () => Object.fromEntries(Object.entries(pins).map(([name, image]) => [name, qualified(image, engine)])) as typeof pins
export const images = pinned()

// The stack the monitoring checks watch: a candidate as candidate.ps1 names it, or the disposable DEMO instance
// MONITORING_WATCHED names (never the DEMO itself: the checks stop its containers).
const instance = process.env.VIETSTAR_CANDIDATE_INSTANCE ?? 'default'
const named = instance !== '' && instance !== 'default'
export const WATCHED = process.env.MONITORING_WATCHED || (named ? `vietstar-candidate-${instance}` : 'vietstar-candidate')
if (WATCHED === 'vietstar-one-demo') throw new Error('MONITORING_WATCHED names the DEMO; these checks stop containers of the stack they watch.')
export const monitoringPrefix = (watched: string) => `vietstar-one-monitoring-${watched.replace(/^vietstar-(?:one-)?/, '')}`
export const PREFIX = monitoringPrefix(WATCHED)
export const PUBLIC_URL = process.env.E2E_BASE_URL ?? (named ? `https://${instance}.candidate.vietstar.test:18444` : 'https://candidate.vietstar.test:18443')

/** Runs a command and returns its standard output; a failure throws with everything it printed. */
export async function command(args: string[], options: { cwd?: string; input?: string; errors?: boolean } = {}): Promise<string> {
  const child = Bun.spawn(args, {
    cwd: options.cwd,
    env: { ...process.env, MSYS_NO_PATHCONV: '1' },
    stdin: options.input === undefined ? 'ignore' : 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (options.input !== undefined) {
    const input = child.stdin as Bun.FileSink
    await input.write(options.input)
    await input.end()
  }
  const [out, error] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
  if ((await child.exited) !== 0) throw new Error(`${args.slice(0, 3).join(' ')} failed:\n${(out + error).slice(-3000)}`)
  return (options.errors ? out + error : out).replaceAll('\r\n', '\n')
}

export const docker = (args: string[], input?: string) => command([...engine, ...args], { input })

/** Everything a container printed, on both streams. */
export const printed = (container: string) => command([...engine, 'logs', container], { errors: true })

export const pwsh = (script: string, cwd?: string) =>
  command(['pwsh', '-NoProfile', '-Command', `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; ${script}`], { cwd })

/**
 * For the checks of a running stack: the engine that holds it, as monitoring.ps1 finds it, unless one is named. A machine
 * with both CLIs may run the candidate on Podman. Without a record of the stack the choice stays as it was.
 */
export async function useWatchedEngine(): Promise<void> {
  if ((process.env.VIETSTAR_CONTAINER_RUNTIME || 'auto').toLowerCase() !== 'auto') return
  const libraries = ['common', 'container-runtime', 'candidate-runtime', 'monitoring-runtime'].map((name) => `. ./infra/scripts/lib/${name}.ps1`)
  const recorded = (await pwsh(`${libraries.join('; ')}; Get-WatchedRuntime '${WATCHED}'`, resolve(import.meta.dir, '../..'))).trim()
  if (!recorded) return
  engine = selectEngine(recorded, true)
  Object.assign(images, pinned())
  process.env.VIETSTAR_CONTAINER_RUNTIME = recorded // For the scripts these checks start.
}

/** Asks until the answer is truthy and returns it. An error while asking counts as "not yet". */
export async function until<T>(what: string, seconds: number, ask: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + seconds * 1000
  let last: unknown
  while (Date.now() < deadline) {
    try {
      const answer = await ask()
      if (answer) return answer
      last = undefined
    } catch (error) {
      last = error
    }
    await Bun.sleep(1000)
  }
  throw new Error(`${what}: not within ${seconds} s${last ? ` (${String(last).slice(0, 500)})` : ''}`)
}

const failures: string[] = []

/** Runs one named check. A failure is reported and the next checks still run. */
export async function check(name: string, run: () => Promise<void>): Promise<void> {
  const started = Date.now()
  try {
    await run()
    console.log(`  ok    ${name} (${Math.round((Date.now() - started) / 1000)} s)`)
  } catch (error) {
    failures.push(name)
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function finish(): void {
  console.log(failures.length ? `${failures.length} failed: ${failures.join('; ')}` : 'all checks passed')
  if (failures.length) process.exitCode = 1
}

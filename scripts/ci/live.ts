// What the checks against running containers share (alert-delivery.ts, monitoring-live.ts, monitoring-measure.ts).

// The candidate stack the monitoring checks watch, as candidate.ps1 names it, and its monitoring stack.
const instance = process.env.VIETSTAR_CANDIDATE_INSTANCE ?? 'default'
const named = instance !== '' && instance !== 'default'
export const WATCHED = named ? `vietstar-candidate-${instance}` : 'vietstar-candidate'
export const PREFIX = `vietstar-one-monitoring-${WATCHED.replace('vietstar-', '')}`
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

export const docker = (args: string[], input?: string) => command(['docker', ...args], { input })

/** Everything a container printed, on both streams. */
export const printed = (container: string) => command(['docker', 'logs', container], { errors: true })

export const pwsh = (script: string, cwd?: string) =>
  command(['pwsh', '-NoProfile', '-Command', `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); $ErrorActionPreference = 'Stop'; ${script}`], { cwd })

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

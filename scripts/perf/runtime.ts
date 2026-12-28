// The container engine that holds a named candidate instance, for the performance scripts: the same choice as the
// operator scripts make (ADR 0017, infra/scripts/lib/container-runtime.ps1). VIETSTAR_CONTAINER_RUNTIME names it;
// unset or auto, it is the engine that has the instance's containers: Docker, or rootless Podman on Linux.
import { execFileSync } from 'node:child_process'

export interface Engine { name: 'docker' | 'podman'; executable: string; args: readonly string[] }

// Podman as the operator scripts run it: the local engine, whatever CONTAINER_HOST says.
export const DOCKER: Engine = { name: 'docker', executable: 'docker', args: [] }
export const PODMAN: Engine = { name: 'podman', executable: 'podman', args: ['--remote=false'] }
const GUIDE = 'docs/infrastructure/container-runtime.md'

/**
 * `holds` answers for one engine: true when it has containers of the instance, false when it has none, undefined
 * when its CLI is missing or its engine does not answer.
 */
export function selectEngine(choice: string | undefined, linux: boolean, prefix: string, holds: (engine: Engine) => boolean | undefined): Engine {
  const wanted = (choice || 'auto').toLowerCase()
  if (!['auto', 'docker', 'podman'].includes(wanted)) throw new Error('Set VIETSTAR_CONTAINER_RUNTIME to auto, docker or podman.')
  if (wanted === 'podman' && !linux) throw new Error('Native rootless Podman is supported on Linux.')
  const candidates = wanted === 'docker' ? [DOCKER] : wanted === 'podman' ? [PODMAN] : linux ? [PODMAN, DOCKER] : [DOCKER]
  const answers = candidates.map((engine) => ({ engine, holds: holds(engine) })).filter((answer) => answer.holds !== undefined)
  if (answers.length === 0) {
    const names = candidates.map((engine) => engine.name).join(' or ')
    throw new Error(`The performance scripts need a container runtime, and ${names} does not answer: start Docker, or rootless Podman on Linux (${GUIDE}).`)
  }
  const owners = answers.filter((answer) => answer.holds)
  if (owners.length > 1) throw new Error(`Docker and Podman both have containers of ${prefix}. Set VIETSTAR_CONTAINER_RUNTIME to the one to measure.`)
  // No engine has the instance: the first that answers, where reading the instance then says that it is not up.
  return (owners[0] ?? answers[0])!.engine
}

// S4036 (a command found through PATH) is a false positive here: this is an operator's tool on a developer machine,
// and the engine's CLI is the operator's own, which has no fixed path across Windows, macOS and Linux.
function holds(prefix: string) {
  return (engine: Engine): boolean | undefined => {
    try {
      const listed = execFileSync(engine.executable, [...engine.args, 'ps', '--all', '--quiet', '--filter', `label=io.vietstar-one.instance=${prefix}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) // NOSONAR
      return listed.trim() !== ''
    } catch {
      return undefined
    }
  }
}

export const engineOf = (prefix: string): Engine => selectEngine(process.env.VIETSTAR_CONTAINER_RUNTIME, process.platform === 'linux', prefix, holds(prefix))

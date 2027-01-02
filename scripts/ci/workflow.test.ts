// The CI workflow and the rules agree on the jobs (task test:ci): every job
// in rules.ts exists, waits for change detection and the jobs rules.ts says it
// needs, is gated on its own id and feeds the CI status job; no job escapes
// the gate.

import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brokenLinks, relativeLinks, strayDocumentation } from './docs'
import { AFTER, JOB_IDS, NEEDS } from './rules'

interface WorkflowJob {
  needs?: string | string[]
  if?: string
  name?: string
}

interface Step {
  id?: string
  name?: string
  uses?: string
  if?: string
  run?: string
  with?: Record<string, unknown>
  env?: Record<string, string>
}

function read(name: string): string {
  return readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8')
}

const workflow = Bun.YAML.parse(read('ci.yml')) as {
  on: Record<string, unknown>
  concurrency: Record<string, string>
  jobs: Record<string, WorkflowJob>
}

const releaseText = read('release.yml')
const release = Bun.YAML.parse(releaseText) as {
  'run-name': string
  on: { workflow_dispatch: { inputs: Record<string, unknown> } }
  concurrency: Record<string, unknown>
  env: Record<string, string>
  jobs: {
    verify: { outputs: Record<string, string>; permissions: Record<string, string>; steps: Step[] }
    image: { needs: string; env: Record<string, string>; permissions: Record<string, string>; steps: Step[] }
  }
}

describe('ci.yml', () => {
  test('defines exactly the rule jobs plus change detection and status', () => {
    expect(Object.keys(workflow.jobs).sort()).toEqual([...JOB_IDS, 'changes', 'status'].sort())
  })

  test.each([...JOB_IDS])('%s waits for change detection (and the jobs it needs) and is gated on its own id', (job) => {
    const definition = workflow.jobs[job]
    const needs = NEEDS[job] ?? AFTER[job]
    expect(definition.needs).toEqual(needs ? ['changes', ...needs] : 'changes')
    const gate = `contains(fromJSON(needs.changes.outputs.jobs), '${job}')`
    // A job that only waits for others still runs when they were skipped.
    expect(definition.if).toBe(AFTER[job] ? `\${{ !cancelled() && ${gate} }}` : gate)
  })

  test.each(Object.entries(AFTER))('%s is told the result of every job it waits for', (job, after) => {
    const definition = workflow.jobs[job] as WorkflowJob & { with?: Record<string, string> }
    for (const waited of after ?? []) expect(definition.with?.[waited]).toBe(`\${{ needs.${waited}.result }}`)
  })

  test('the status job needs every job and always runs', () => {
    const status = workflow.jobs.status
    expect(status.name).toBe('CI status')
    expect(status.if).toBe('always()')
    expect([...(status.needs as string[])].sort()).toEqual([...JOB_IDS, 'changes'].sort())
  })

  test('supports pull requests, pushes, manual and scheduled full runs', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'schedule', 'workflow_dispatch'])
  })

  // GitHub keeps one pending run per concurrency group and cancels the older
  // one, so a group per branch left commits on main without a verdict.
  test('a pull request supersedes its older run; every other commit has its own group', () => {
    expect(workflow.concurrency).toEqual({
      group: "ci-${{ github.event_name == 'pull_request' && github.ref || github.sha }}",
      'cancel-in-progress': "${{ github.event_name == 'pull_request' }}",
    })
  })
})

// The backend image is built without the GitHub Actions layer cache: its
// publish layer never hits (the build arguments differ per commit), and
// downloading the restore layer takes longer than the restore
// (vietstar-docs:ci-cd-findings, F-02). The web and Keycloak
// images keep theirs.
describe('image layer cache', () => {
  const scope = "matrix.image != 'backend' && format('type=gha,scope=release-{0}', matrix.image) || ''"
  const images = Bun.YAML.parse(read('images.yml')) as { jobs: { images: { steps: Step[] } } }
  const ciBuild = images.jobs.images.steps.find((step) => step.uses?.startsWith('docker/build-push-action@'))
  const [scan, push] = release.jobs.image.steps.filter((step) => step.uses?.startsWith('docker/build-push-action@'))

  test('CI reads the cache for the web and Keycloak images only, and never writes it', () => {
    expect(ciBuild?.with?.['cache-from']).toBe(`\${{ ${scope} }}`)
    expect(ciBuild?.with?.['cache-to']).toBeUndefined()
  })

  test('the release reads and writes it for the web and Keycloak images only', () => {
    expect(scan.with?.['cache-from']).toBe(`\${{ ${scope} }}`)
    expect(scan.with?.['cache-to']).toBe(
      "${{ matrix.image != 'backend' && format('type=gha,scope=release-{0},mode=max', matrix.image) || '' }}",
    )
    expect(push.with?.['cache-from']).toBe(`\${{ ${scope} }}`)
    expect(push.with?.['cache-to']).toBeUndefined()
  })
})

// The Chromium install and the candidate stack start do not need each other:
// they overlap, and the browser suite starts only after both succeeded.
describe('web-e2e.yml', () => {
  const steps = (Bun.YAML.parse(read('web-e2e.yml')) as { jobs: { 'web-e2e': { steps: (Step & { run?: string })[] } } }).jobs[
    'web-e2e'
  ].steps
  const prepare = steps.findIndex((step) => step.run?.includes('e2e:browsers'))
  const script = steps[prepare].run ?? ''

  test('the stack starts while Chromium installs, and the step waits for the install', () => {
    const order = ['bun run --cwd apps/web e2e:browsers', 'install_pid=$!', 'candidate.ps1 up', 'if ! wait "$install_pid"; then']
    const positions = order.map((text) => script.indexOf(text))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))
    expect(script).toContain('exit 1')
    expect(steps.filter((step) => step.run?.includes('candidate.ps1 up'))).toHaveLength(1)
  })

  test('the browser suite runs after that step', () => {
    expect(steps.findIndex((step) => step.run?.includes('scripts/ci/e2e.sh'))).toBeGreaterThan(prepare)
  })
})

// A new look is approved by a person who commits the picture, never by a run (vietstar-docs:screen-patterns).
describe('web.yml layout checks', () => {
  const steps = (Bun.YAML.parse(read('web.yml')) as { jobs: { web: { steps: (Step & { run?: string })[] } } }).jobs.web.steps
  const layout = steps.findIndex((step) => step.id === 'layout')

  test('no step writes approved pictures', () => {
    expect(steps[layout].run).toBe('bun run test:visual')
    expect(steps.filter((step) => step.run?.includes('--update-snapshots'))).toEqual([])
  })

  test('a failure keeps the pictures, and only pictures', () => {
    const upload = steps[layout + 1]
    expect(upload.if).toBe("failure() && steps.layout.outcome == 'failure'")
    expect(upload.with?.path).toBe('apps/web/e2e/test-results/visual/**/*.png')
  })
})

// Upstream images run as published are scanned as pinned: the pin file is the only place that names them.
describe('monitoring-images.yml', () => {
  const text = read('monitoring-images.yml')
  const job = (
    Bun.YAML.parse(text) as { jobs: { scan: { strategy: { matrix: { image: string[]; include?: unknown } }; steps: (Step & { run?: string })[] } } }
  ).jobs.scan
  const pins = JSON.parse(readFileSync(new URL('../../infra/config/images.json', import.meta.url), 'utf8')) as Record<string, string>

  test('scans the monitoring stack and the Playwright image of the local layout checks', () => {
    expect(job.strategy.matrix.image).toEqual(['alloy', 'prometheus', 'alertmanager', 'loki', 'tempo', 'grafana', 'socket-proxy', 'playwright'])
    for (const image of job.strategy.matrix.image) expect(pins[image]).toMatch(/@sha256:[0-9a-f]{64}$/)
  })

  test('the reference comes from the pin file: the workflow names no registry and no digest', () => {
    expect(job.steps.find((step) => step.id === 'pin')?.run).toContain("jq -er --arg name \"$IMAGE\" '.[$name]' infra/config/images.json")
    expect(text).not.toMatch(/sha256:|mcr\.microsoft\.com|docker\.io|ghcr\.io/)
  })

  test('one policy for every image: fixable critical findings fail, with no exception per image', () => {
    const scan = job.steps.find((step) => step.uses?.startsWith('anchore/scan-action@'))
    expect(scan?.with).toEqual({ image: '${{ steps.pin.outputs.reference }}', 'fail-build': true, 'severity-cutoff': 'critical', 'only-fixed': true, 'output-format': 'table' })
    expect(scan?.if).toBeUndefined()
    expect(job.strategy.matrix.include).toBeUndefined()
    expect(text).not.toContain('continue-on-error')
  })
})

describe('workflow-trial.yml', () => {
  const text = read('workflow-trial.yml')
  const trial = Bun.YAML.parse(text) as {
    on: Record<string, unknown>
    permissions: Record<string, string>
    jobs: { 'workflow-trial': { permissions?: unknown; steps: Step[] } }
  }
  const steps = trial.jobs['workflow-trial'].steps
  const index = (part: string) => steps.findIndex((step) => (step.run ?? step.uses ?? '').includes(part))

  test('the engine runs beside no credential: read-only, no secret, nothing inherited from the caller', () => {
    expect(trial.permissions).toEqual({ contents: 'read' })
    expect(trial.jobs['workflow-trial'].permissions).toBeUndefined()
    expect(text).not.toMatch(/secrets[.:[]|github\.token|GITHUB_TOKEN/)
    expect((workflow.jobs['workflow-trial'] as WorkflowJob & { secrets?: unknown }).secrets).toBeUndefined()
    expect(steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['persist-credentials']).toBe(false)
  })

  test('the image it scans is the pinned one', () => {
    const pins = JSON.parse(readFileSync(new URL('../../infra/config/images.json', import.meta.url), 'utf8')) as Record<string, string>
    expect(pins['flowable-rest']).toMatch(/@sha256:[0-9a-f]{64}$/)
    expect(steps.find((step) => step.id === 'pin')?.run).toContain("jq -er '.[\"flowable-rest\"]' infra/config/images.json")
    for (const action of ['anchore/sbom-action@', 'anchore/scan-action@']) {
      expect(steps.find((step) => step.uses?.startsWith(action))?.with?.image).toBe('${{ steps.pin.outputs.reference }}')
    }
    expect(text).not.toContain('flowable/')
  })

  test('the verdict comes last, also after a failure, and nothing lets a failed step pass', () => {
    const verdict = index('--filter-trait "Category=Verdict"')
    expect(index('--filter-not-trait "Category=Verdict"')).toBeGreaterThan(-1)
    expect(verdict).toBeGreaterThan(index('--filter-not-trait "Category=Verdict"'))
    expect(steps[verdict].if).toBe('always()')
    expect(verdict).toBeGreaterThan(index('anchore/sbom-action@'))
    expect(verdict).toBeGreaterThan(index('anchore/scan-action@'))
    expect(steps[index('actions/upload-artifact@')].if).toBe('always()')
    expect(text).not.toContain('continue-on-error')
  })
})

// GitHub lists a workflow_run run under the default branch's head, not under
// the commit whose CI run triggered it: the verified revision is the only
// source for what is checked out, built, labelled, tagged and recorded.
describe('release.yml', () => {
  const revision = '${{ needs.verify.outputs.sha }}'
  const steps = release.jobs.image.steps
  const index = (id: string) => steps.findIndex((step) => step.id === id)
  const builds = steps.filter((step) => step.uses?.startsWith('docker/build-push-action@'))

  test('the run is named after the revision it publishes', () => {
    expect(release['run-name']).toBe('Release ${{ github.event.workflow_run.head_sha || inputs.sha }}')
  })

  test('one revision is never published by two runs at once, and no run is cancelled', () => {
    expect(release.concurrency).toEqual({
      group: 'release-${{ github.event.workflow_run.head_sha || inputs.sha }}',
      'cancel-in-progress': false,
    })
  })

  test('checks out, labels and tags the verified revision, never the run\'s own SHA', () => {
    expect(release.jobs.image.needs).toBe('verify')
    expect(release.jobs.image.env.SHA).toBe(revision)
    expect(steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.ref).toBe(revision)
    expect(builds).toHaveLength(2)
    for (const build of builds) expect(build.with?.['build-args']).toContain('REVISION=${{ env.SHA }}')
    expect(releaseText).not.toMatch(/github\.sha|GITHUB_SHA/)
  })

  test('pushes the commit tag only: there is no mutable tag an older release could move', () => {
    const pushes = builds.filter((build) => build.with?.push === true)
    expect(pushes.map((build) => build.with?.tags)).toEqual(['${{ steps.meta.outputs.tag }}'])
    expect(releaseText).not.toMatch(/:latest|type=raw|docker push|imagetools create/)
  })

  test('a tag that is already published is not built or pushed again without an explicit rebuild', () => {
    expect(Object.keys(release.on.workflow_dispatch.inputs).sort()).toEqual(['rebuild', 'sha'])
    const published = index('published')
    expect(published).toBeGreaterThan(-1)
    for (const step of steps.slice(published + 1)) {
      const records = step.id === 'record' || step.uses?.startsWith('actions/upload-artifact@')
      if (!records) expect(step.if).toBe("steps.published.outputs.digest == ''")
    }
    expect(steps[index('record')].env?.DIGEST).toBe('${{ steps.push.outputs.digest || steps.published.outputs.digest }}')
  })
})

// A run's token writes only to the namespace of the account that owns the
// repository. The workflow names its namespace once and refuses any other
// owner, so a transfer or a fork publishes nothing until that line changes.
describe('release.yml publishing namespace', () => {
  const namespace = release.env.REGISTRY_NAMESPACE
  const guard = release.jobs.verify.steps[0]
  const meta = release.jobs.image.steps.find((step) => step.id === 'meta')
  const bash = (script: string, env: Record<string, string>) => {
    const result = Bun.spawnSync(['bash', '-c', script], { env: { PATH: process.env.PATH ?? '', REGISTRY_NAMESPACE: namespace, ...env } })
    return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() }
  }
  const owner = namespace.slice('ghcr.io/'.length)

  test('one namespace, in lower case, written once', () => {
    expect(namespace).toMatch(/^ghcr\.io\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
    expect(releaseText.match(/ghcr\.io\/[a-z0-9]/gi)).toHaveLength(1)
    expect(releaseText).not.toMatch(/github\.repository_owner|vars\.|GITHUB_REPOSITORY,,/)
  })

  test('the first step of the run refuses another owner, and nothing skips it', () => {
    expect(guard.id).toBe('namespace')
    expect(guard.if).toBeUndefined()
    expect(guard).not.toHaveProperty('continue-on-error')
    expect(release.jobs.image.needs).toBe('verify')
    expect(release.jobs.verify.permissions).toEqual({ actions: 'read', contents: 'read' })
    expect(release.jobs.image.permissions).toEqual({ contents: 'read', packages: 'write' })
  })

  test.each([owner, owner.toUpperCase()])('the owner %s passes, whatever its case', (login) => {
    expect(bash(guard.run ?? '', { GITHUB_REPOSITORY_OWNER: login, GITHUB_REPOSITORY: `${login}/vietstar-one` }).code).toBe(0)
  })

  test.each(['another-owner', `${owner}-fork`, ''])('the owner "%s" fails the run and says why', (login) => {
    const result = bash(guard.run ?? '', { GITHUB_REPOSITORY_OWNER: login, GITHUB_REPOSITORY: `${login}/vietstar-one` })
    expect(result.code).toBe(1)
    expect(result.output).toContain('::error title=Unexpected publishing namespace::')
    expect(result.output).toContain(`release.yml names ${namespace}`)
  })

  test('image names are that namespace and the repository name, in lower case', () => {
    const output = join(mkdtempSync(join(tmpdir(), 'release-meta-')), 'output')
    const env = { GITHUB_REPOSITORY: 'Another-Owner/Vietstar-One', IMAGE: 'backend', SHA: 'HEAD', GITHUB_OUTPUT: output }
    expect(bash(meta?.run ?? '', env).code).toBe(0)
    const lines = readFileSync(output, 'utf8').split('\n')
    expect(lines).toContain(`repository=${namespace}/vietstar-one-backend`)
    expect(lines).toContain(`tag=${namespace}/vietstar-one-backend:sha-HEAD`)
  })

  // The label links a package to its repository; it changes with the namespace, in the same pull request.
  test.each(['backend', 'web', 'keycloak'])('the %s image names the repository of the same owner as its source', (image) => {
    const dockerfile = readFileSync(new URL(`../../docker/${image}.Dockerfile`, import.meta.url), 'utf8')
    const sources = [...dockerfile.matchAll(/org\.opencontainers\.image\.source="([^"]+)"/g)].map((match) => match[1].toLowerCase())
    expect(sources).toEqual([`https://github.com/${owner}/vietstar-one`])
  })
})

describe('documentation links', () => {
  test('finds relative links and ignores external ones, anchors and code', () => {
    const markdown = [
      '[a](../adr/0001.md#context) [b](https://example.com) [c](#local) ![d](img/x.png)',
      '`[e](not-a-link.md)`',
      '```',
      '[f](inside-fence.md)',
      '```',
      '[ref]: ./other.md',
    ].join('\n')
    expect(relativeLinks(markdown)).toEqual(['../adr/0001.md', 'img/x.png', './other.md'])
  })

  test('reports links to missing files and outside the repository', () => {
    const files: Record<string, string> = { 'docs/a.md': '[ok](b.md) [missing](c.md) [up](../../x.md)', 'docs/b.md': '' }
    const problems = brokenLinks(Object.keys(files), (p) => p in files || p === 'docs', (p) => files[p])
    expect(problems).toEqual(['docs/a.md: broken link to c.md', 'docs/a.md: broken link to ../../x.md'])
  })

  test('a link to a file that is held back is reported as held, not as broken', () => {
    const files: Record<string, string> = { 'docs/a.md': '[held](held.md) [missing](c.md)' }
    const heldLinks: string[] = []
    const problems = brokenLinks(Object.keys(files), (p) => p in files, (p) => files[p], new Set(['docs/held.md']), heldLinks)
    expect(problems).toEqual(['docs/a.md: broken link to c.md'])
    expect(heldLinks).toEqual(['docs/a.md: link to held.md, which is held for review and not published'])
  })

  test('documentation is not tracked in this repository', () => {
    const tracked = ['README.md', 'AGENTS.md', 'apps/keycloak-theme/docs/screenshots/login-desktop.png', 'apps/web/README.md']
    expect(strayDocumentation(tracked)).toEqual([])
    expect(strayDocumentation([...tracked, 'DESIGN.md', 'docs/adr/0001.md', 'docs/plans/images/x.png'])).toEqual(['DESIGN.md', 'docs/adr/0001.md', 'docs/plans/images/x.png'])
    const here = Bun.spawnSync(['git', 'ls-files', '-z'], { stdout: 'pipe' }).stdout.toString().split('\0').filter(Boolean)
    expect(strayDocumentation(here)).toEqual([])
  })
})

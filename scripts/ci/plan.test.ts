// Change classification and job decisions (task test:ci).

import { describe, expect, test } from 'bun:test'
import { jobsToRun, parseNameStatus, plan, summary, touchedPaths, type Change } from './plan'
import { JOB_IDS, ruleFor } from './rules'

const modified = (...paths: string[]): Change[] => paths.map((path) => ({ status: 'M', path }))
const pr = (changes: Change[] | null) => jobsToRun(plan({ event: 'pull_request', ref: 'refs/pull/1/merge', changes }))

describe('classification', () => {
  test.each([
    ['README.md', 'docs'],
    ['docs/adr/0001-terraform-local-infrastructure.md', 'docs'],
    ['crates/database/migrations/README.md', 'docs'],
    ['crates/database/migrations/0007_catalog.sql', 'database'],
    ['crates/modules/identity/Cargo.toml', 'rust-dependencies'],
    ['Cargo.lock', 'rust-dependencies'],
    ['bun.lock', 'web-dependencies'],
    ['apps/web/package.json', 'web-dependencies'],
    ['apps/web/vite.config.ts', 'web-gateway'],
    ['contracts/proto/vietstar/system/v1/system.proto', 'contracts'],
    ['packages/api-client/src/gen/vietstar/system/v1/system_pb.ts', 'contracts'],
    ['apps/web/src/routes/index.tsx', 'frontend'],
    ['packages/ui/src/button.tsx', 'frontend'],
    ['crates/modules/catalog/src/lib.rs', 'backend'],
    ['apps/server/src/main.rs', 'backend'],
    ['infra/tasks/grpc.yml', 'toolchain'],
    ['infra/config/garage/garage.toml', 'test-services'],
    ['infra/scripts/demo.ps1', 'operator-scripts'],
    ['infra/terraform/modules/postgres/main.tf', 'operator-scripts'],
    ['infra/config/caddy/Caddyfile.demo.tftpl', 'infrastructure'],
    ['.github/workflows/ci.yml', 'ci'],
    ['scripts/ci/rules.ts', 'ci'],
    ['.github/workflows/release.yml', 'workflows'],
    ['scripts/fitness/size.ts', 'architecture'],
    ['Dockerfile', 'container'],
    ['src/Vietstar.Outbox/OutboxWorker.cs', 'dotnet'],
    ['tests/Vietstar.Foundation.Tests/PipelineFixture.cs', 'dotnet'],
    ['Directory.Packages.props', 'dotnet'],
    ['docker/backend.Dockerfile', 'dotnet'],
    ['apps/keycloak-theme/src/login/pages/login/login.component.ts', 'keycloak-theme'],
    ['docker/keycloak.Dockerfile', 'keycloak-theme'],
    ['apps/web-ng/src/app/app.routes.ts', 'web-angular'],
    ['docker/web.Dockerfile', 'web-angular'],
    ['packages/design-tokens/tokens.css', 'web-angular'],
    ['.github/workflows/web-angular.yml', 'ci'],
    ['src/Vietstar.Migrations/Legacy/README.md', 'docs'],
  ])('%s is %s', (path, category) => {
    expect(ruleFor(path)?.category).toBe(category as never)
  })

  test('an unknown path has no rule', () => {
    expect(ruleFor('tools/new-thing.py')).toBeNull()
    expect(ruleFor('.github/dependabot.yml')).toBeNull()
  })

  test('every tracked file is classified', () => {
    const tracked = Bun.spawnSync(['git', 'ls-files'], { stdout: 'pipe' }).stdout.toString().split('\n').filter(Boolean)
    expect(tracked.filter((path) => !ruleFor(path))).toEqual([])
  })
})

describe('pull request decisions', () => {
  test('documentation only runs the docs check only', () => {
    expect(pr(modified('README.md', 'docs/deployment/demo.md'))).toEqual(['docs'])
  })

  test('frontend only does not run the backend checks', () => {
    const jobs = pr(modified('apps/web/src/routes/index.tsx'))
    expect(jobs).toEqual(['architecture', 'contracts-and-web', 'web-e2e'])
    expect(jobs).not.toContain('rust')
    expect(jobs).not.toContain('supply-chain')
  })

  test('backend only does not run the frontend checks', () => {
    const jobs = pr(modified('crates/modules/catalog/src/lib.rs'))
    expect(jobs).toEqual(['architecture', 'rust', 'web-e2e'])
    expect(jobs).not.toContain('contracts-and-web')
  })

  test('shared dependencies run every affected component', () => {
    expect(pr(modified('Cargo.lock'))).toEqual(['architecture', 'rust', 'supply-chain', 'web-e2e'])
    expect(pr(modified('bun.lock'))).toEqual(['architecture', 'rust', 'web-angular', 'contracts-and-web', 'web-e2e'])
    expect(pr(modified('mise.toml'))).toEqual([...JOB_IDS])
  })

  test('contracts run the Rust, C# and TypeScript sides', () => {
    expect(pr(modified('contracts/proto/vietstar/system/v1/system.proto'))).toEqual(['architecture', 'rust', 'dotnet', 'web-angular', 'contracts-and-web', 'web-e2e'])
  })

  test('migrations run the database, integration and restore checks', () => {
    expect(pr(modified('crates/database/migrations/0009_x.sql'))).toEqual(['architecture', 'rust', 'web-e2e', 'infrastructure'])
  })

  test('operator scripts run the Linux and Windows infrastructure checks', () => {
    expect(pr(modified('infra/scripts/local.ps1'))).toEqual(['architecture', 'infrastructure', 'windows-scripts'])
  })

  test('cross-component changes run the union of their checks', () => {
    expect(pr(modified('apps/web/src/main.tsx', 'crates/outbox/src/lib.rs', 'docs/plans/x.md'))).toEqual([
      'architecture',
      'docs',
      'rust',
      'contracts-and-web',
      'web-e2e',
    ])
  })

  test('the CI pipeline itself runs everything', () => {
    expect(pr(modified('scripts/ci/rules.ts'))).toEqual([...JOB_IDS])
    expect(pr(modified('.github/workflows/release.yml'))).toEqual(['architecture', 'workflows'])
  })

  test('unknown changes run the full pipeline', () => {
    const p = plan({ event: 'pull_request', ref: '', changes: modified('README.md', 'tools/new-thing.py') })
    expect(p.mode).toBe('full')
    expect(p.unknown).toEqual(['tools/new-thing.py'])
    expect(jobsToRun(p)).toEqual([...JOB_IDS])
  })

  test('undeterminable changes run the full pipeline', () => {
    const p = plan({ event: 'pull_request', ref: '', changes: null })
    expect(p.mode).toBe('full')
    expect(jobsToRun(p)).toEqual([...JOB_IDS])
  })

  test('a deleted file is classified by its path', () => {
    expect(pr([{ status: 'D', path: 'crates/outbox/src/store/retention.rs' }])).toEqual(['architecture', 'rust', 'web-e2e'])
  })

  test('a renamed file counts for both its old and its new component', () => {
    const jobs = pr([{ status: 'R', from: 'docs/notes.md', path: 'apps/web/src/notes.ts' }])
    expect(jobs).toEqual(['architecture', 'docs', 'contracts-and-web', 'web-e2e'])
  })

  test('no changed files run no jobs', () => {
    expect(pr([])).toEqual([])
  })
})

describe('full runs', () => {
  test('a manual run runs everything, Windows included', () => {
    expect(jobsToRun(plan({ event: 'workflow_dispatch', ref: 'refs/heads/feature', changes: [] }))).toEqual([...JOB_IDS])
  })

  test('the scheduled regression runs everything', () => {
    expect(jobsToRun(plan({ event: 'schedule', ref: 'refs/heads/main', changes: [] }))).toEqual([...JOB_IDS])
  })

  test('a push to main runs everything except the Windows job, which follows its inputs', () => {
    const docs = plan({ event: 'push', ref: 'refs/heads/main', changes: modified('README.md') })
    expect(docs.mode).toBe('full')
    expect(jobsToRun(docs)).toEqual(JOB_IDS.filter((job) => job !== 'windows-scripts'))
    const scripts = plan({ event: 'push', ref: 'refs/heads/main', changes: modified('infra/scripts/demo.ps1') })
    expect(jobsToRun(scripts)).toContain('windows-scripts')
  })

  test('a push to main with an unknown history runs Windows too', () => {
    expect(jobsToRun(plan({ event: 'push', ref: 'refs/heads/main', changes: null }))).toEqual([...JOB_IDS])
  })
})

describe('git output and reporting', () => {
  test('parses added, modified, deleted, renamed and copied entries', () => {
    const output = ['A', 'new.ts', 'M', 'a b.md', 'D', 'gone.rs', 'R087', 'old.rs', 'new.rs', 'C100', 'src.ts', 'copy.ts', ''].join('\0')
    expect(parseNameStatus(output)).toEqual([
      { status: 'A', path: 'new.ts' },
      { status: 'M', path: 'a b.md' },
      { status: 'D', path: 'gone.rs' },
      { status: 'R', from: 'old.rs', path: 'new.rs' },
      { status: 'C', from: 'src.ts', path: 'copy.ts' },
    ])
  })

  test('touched paths include both sides of a rename, once', () => {
    expect(touchedPaths([{ status: 'R', from: 'a', path: 'b' }, { status: 'M', path: 'a' }])).toEqual(['a', 'b'])
  })

  test('the summary names every job and why it runs or is skipped', () => {
    const text = summary(plan({ event: 'pull_request', ref: '', changes: modified('docs/x.md') }))
    for (const job of JOB_IDS) expect(text).toContain(`\`${job}\``)
    expect(text).toContain('| `docs` | yes | docs changed (1 file) |')
    expect(text).toContain('| `rust` | skipped | no affecting change |')
  })
})

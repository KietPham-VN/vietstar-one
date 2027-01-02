// Change classification and job decisions (task test:ci).

import { describe, expect, test } from 'bun:test'
import { jobsToRun, parseNameStatus, plan, summary, touchedPaths, type Change } from './plan'
import { JOB_IDS, NEEDS, RULES, ruleFor } from './rules'

const modified = (...paths: string[]): Change[] => paths.map((path) => ({ status: 'M', path }))
const pr = (changes: Change[] | null) => jobsToRun(plan({ event: 'pull_request', ref: 'refs/pull/1/merge', changes }))

describe('classification', () => {
  test.each([
    ['README.md', 'docs'],
    ['apps/web/README.md', 'docs'],
    // Documentation added again is planned for the docs job, which refuses it (docs.ts).
    ['docs/adr/0001.md', 'docs'],
    ['src/Vietstar.Migrations/Legacy/README.md', 'docs'],
    ['src/Vietstar.Migrations/Migrations/20261213180643_ExternalIdentity.cs', 'database'],
    ['src/Vietstar.Migrations/Legacy/20261214000000_catalog.sql', 'database'],
    ['Directory.Packages.props', 'dotnet-dependencies'],
    ['src/Vietstar.Server/packages.lock.json', 'dotnet-dependencies'],
    ['tests/Vietstar.Identity.Tests/packages.lock.json', 'dotnet-dependencies'],
    ['global.json', 'dotnet-dependencies'],
    ['bun.lock', 'web-dependencies'],
    ['apps/web/package.json', 'web-dependencies'],
    ['apps/keycloak-theme/package.json', 'keycloak-theme-dependencies'],
    ['packages/design-tokens/package.json', 'design-tokens'],
    ['contracts/proto/vietstar/system/v1/system.proto', 'contracts'],
    ['packages/api-client/src/gen/vietstar/system/v1/system_pb.ts', 'contracts'],
    ['apps/web/src/app/app.routes.ts', 'frontend'],
    ['apps/web/e2e/session.spec.ts', 'frontend'],
    ['apps/web/e2e/visual/baselines/leads-390.png', 'layout-checks'],
    ['apps/web/e2e/playwright.visual.config.ts', 'layout-checks'],
    ['infra/scripts/visual-tests.ps1', 'layout-checks'],
    ['infra/scripts/lib/visual-tests.ps1', 'layout-checks'],
    ['infra/scripts/tests/visual-tests.tests.ps1', 'layout-checks'],
    ['apps/web/e2e/static-build.ts', 'frontend'],
    ['docker/web.Dockerfile', 'frontend'],
    ['packages/design-tokens/tokens.json', 'design-tokens'],
    ['src/Vietstar.Outbox/OutboxWorker.cs', 'backend'],
    ['docker/backend.Dockerfile', 'backend'],
    ['Vietstar.slnx', 'backend'],
    ['tests/Vietstar.Foundation.Tests/PipelineFixture.cs', 'dotnet-tests'],
    ['tests/Vietstar.WorkflowTrial/TrialTimings.cs', 'workflow-trial'],
    ['tests/Vietstar.WorkflowTrial.Checks/StopOne/licences.json', 'workflow-trial'],
    ['.github/workflows/workflow-trial.yml', 'ci'],
    ['apps/keycloak-theme/src/login/pages/login/login.component.ts', 'keycloak-theme'],
    ['docker/keycloak.Dockerfile', 'keycloak-theme'],
    ['infra/tasks/grpc.yml', 'toolchain'],
    ['infra/config/garage/garage.toml', 'test-services'],
    ['infra/keycloak/realm/vietstar.json', 'identity-realm'],
    ['infra/scripts/candidate.ps1', 'candidate'],
    ['infra/config/monitoring/prometheus/alerts.yml', 'monitoring'],
    ['infra/scripts/lib/alertmanager.ps1', 'monitoring'],
    ['infra/scripts/lib/common.ps1', 'candidate'],
    ['infra/terraform/modules/postgres/main.tf', 'candidate'],
    ['infra/terraform/environments/candidate/main.tf', 'candidate'],
    ['infra/config/caddy/Caddyfile.candidate.tftpl', 'candidate'],
    ['infra/config/caddy/unavailable.html', 'candidate'],
    ['infra/scripts/demo.ps1', 'demo-deployment'],
    ['infra/scripts/demo/slots.ps1', 'demo-deployment'],
    ['infra/terraform/environments/demo/main.tf', 'demo-deployment'],
    ['infra/config/caddy/Caddyfile.tftpl', 'infrastructure'],
    ['.github/workflows/ci.yml', 'ci'],
    ['.github/workflows/web.yml', 'ci'],
    ['.github/workflows/web-e2e.yml', 'ci'],
    ['.github/workflows/images.yml', 'ci'],
    ['.github/workflows/image-scan.yml', 'ci'],
    ['.github/workflows/monitoring-images.yml', 'ci'],
    ['.github/workflows/monitoring-live.yml', 'ci'],
    ['.github/workflows/sonar.yml', 'ci'],
    ['scripts/ci/rules.ts', 'ci'],
    ['.github/workflows/release.yml', 'workflows'],
    ['scripts/fitness/size.ts', 'architecture'],
    ['.dockerignore', 'container'],
    ['LICENSE', 'docs'],
    ['docs/a/b.md', 'docs'],
  ])('%s is %s', (path, category) => {
    expect(ruleFor(path)?.category).toBe(category as never)
  })

  test('an unknown path has no rule', () => {
    expect(ruleFor('tools/new-thing.py')).toBeNull()
    expect(ruleFor('.github/dependabot.yml')).toBeNull()
    // A picture added under docs/ runs everything, the docs job that refuses it included.
    expect(ruleFor('docs/plans/images/x.png')).toBeNull()
  })

  test('every tracked file is classified', () => {
    const tracked = Bun.spawnSync(['git', 'ls-files'], { stdout: 'pipe' }).stdout.toString().split('\n').filter(Boolean)
    expect(tracked.filter((path) => !ruleFor(path))).toEqual([])
  })
})

describe('pull request decisions', () => {
  test('documentation only runs the docs check only', () => {
    expect(pr(modified('README.md', 'apps/web/README.md'))).toEqual(['docs'])
  })

  test('frontend only does not run the backend checks', () => {
    const jobs = pr(modified('apps/web/src/app/app.routes.ts'))
    expect(jobs).toEqual(['architecture', 'web', 'codeql', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(jobs).not.toContain('dotnet')
    expect(jobs).not.toContain('supply-chain')
  })

  test('a changed approved picture runs the web job, which compares it, without the images and the browser suite', () => {
    expect(pr(modified('apps/web/e2e/visual/baselines/leads-390.png'))).toEqual(['architecture', 'web', 'codeql', 'sonar'])
  })

  test('whatever styles or feeds the gallery runs the job that checks its layout', () => {
    const inputs = ['packages/design-tokens/tokens.json', 'apps/web/src/app/shared/ui/page-header.ts', 'apps/web/src/testing/gallery/backend.ts', 'bun.lock', 'packages/api-client/package.json']
    for (const path of inputs) expect(pr(modified(path))).toContain('web')
  })

  test('backend only does not run the frontend checks', () => {
    const jobs = pr(modified('src/Vietstar.Catalog/CatalogModule.cs'))
    expect(jobs).toEqual(['architecture', 'dotnet', 'codeql', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(jobs).not.toContain('web')
  })

  test('.NET tests run the dotnet job only, not the browser suite', () => {
    expect(pr(modified('tests/Vietstar.Outbox.Tests/OutboxTestBase.cs'))).toEqual(['architecture', 'dotnet', 'codeql', 'sonar'])
  })

  test('the workflow engine trial runs for its own files, not for the application it stands beside', () => {
    expect(pr(modified('tests/Vietstar.WorkflowTrial.Checks/EngineChecks.cs')).toSorted()).toEqual(['architecture', 'codeql', 'dotnet', 'sonar', 'workflow-trial'])
    for (const path of ['src/Vietstar.Outbox/OutboxWorker.cs', 'tests/Vietstar.Outbox.Tests/LeaseTests.cs', 'infra/config/images.json', 'apps/web/src/main.ts']) {
      expect(pr(modified(path))).not.toContain('workflow-trial')
    }
    expect(jobsToRun(plan({ event: 'push', ref: 'refs/heads/main', changes: modified('README.md') }))).not.toContain('workflow-trial')
    expect(jobsToRun(plan({ event: 'push', ref: 'refs/heads/main', changes: modified('tests/Vietstar.WorkflowTrial/TrialTimings.cs') }))).toContain('workflow-trial')
  })

  test('shared dependencies run every affected component', () => {
    expect(pr(modified('Directory.Packages.props'))).toEqual(['architecture', 'dotnet', 'supply-chain', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(pr(modified('bun.lock'))).toEqual(['architecture', 'web', 'supply-chain', 'contracts', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(pr(modified('apps/keycloak-theme/bun.lock'))).toEqual(['architecture', 'keycloak-theme', 'supply-chain', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(pr(modified('mise.toml'))).toEqual([...JOB_IDS])
  })

  test('contracts run the C# and TypeScript sides', () => {
    expect(pr(modified('contracts/proto/vietstar/system/v1/system.proto'))).toEqual(['architecture', 'dotnet', 'web', 'contracts', 'images', 'image-scan', 'web-e2e', 'sonar'])
  })

  test('migrations run the database, integration, browser and restore checks', () => {
    expect(pr(modified('src/Vietstar.Migrations/SchemaMigrator.cs'))).toEqual([
      'architecture',
      'dotnet',
      'codeql',
      'images',
      'image-scan',
      'web-e2e',
      'blue-green',
      'infrastructure',
      'sonar',
    ])
  })

  test('the Keycloak theme and the realm reach the browser suite', () => {
    expect(pr(modified('apps/keycloak-theme/src/login/KcPage.ts'))).toEqual(['architecture', 'keycloak-theme', 'codeql', 'images', 'image-scan', 'web-e2e', 'sonar'])
    expect(pr(modified('infra/keycloak/realm/vietstar.json'))).toEqual(['architecture', 'dotnet', 'images', 'image-scan', 'web-e2e', 'infrastructure'])
  })

  test('operator scripts run the Linux and Windows infrastructure checks', () => {
    expect(pr(modified('infra/scripts/local.ps1'))).toEqual(['architecture', 'infrastructure', 'windows-scripts', 'sonar'])
  })

  test('the candidate stack scripts also run the browser suite', () => {
    expect(pr(modified('infra/scripts/candidate.ps1'))).toEqual(['architecture', 'images', 'image-scan', 'web-e2e', 'blue-green', 'infrastructure', 'windows-scripts', 'sonar'])
  })

  test('the DEMO deployment scripts rehearse blue-green with this commit\'s images, without the browser suite', () => {
    const jobs = pr(modified('infra/scripts/demo/slots.ps1'))
    expect(jobs).toEqual(['architecture', 'images', 'image-scan', 'blue-green', 'infrastructure', 'windows-scripts', 'sonar'])
    expect(jobs).not.toContain('web-e2e')
  })

  test('cross-component changes run the union of their checks', () => {
    expect(pr(modified('apps/web/src/main.ts', 'src/Vietstar.Outbox/OutboxWorker.cs', 'THIRD-PARTY-NOTICES.md'))).toEqual([
      'architecture',
      'docs',
      'dotnet',
      'web',
      'codeql',
      'images',
      'image-scan',
      'web-e2e',
      'sonar',
    ])
  })

  test('the CI pipeline itself runs everything', () => {
    expect(pr(modified('scripts/ci/rules.ts'))).toEqual([...JOB_IDS])
    expect(pr(modified('.github/workflows/release.yml'))).toEqual(['architecture', 'workflows', 'codeql', 'sonar'])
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
    expect(pr([{ status: 'D', path: 'src/Vietstar.Outbox/Retention.cs' }])).toEqual(['architecture', 'dotnet', 'codeql', 'images', 'image-scan', 'web-e2e', 'sonar'])
  })

  test('a renamed file counts for both its old and its new component', () => {
    const jobs = pr([{ status: 'R', from: 'notes.md', path: 'apps/web/src/notes.ts' }])
    expect(jobs).toEqual(['architecture', 'docs', 'web', 'codeql', 'images', 'image-scan', 'web-e2e', 'sonar'])
  })

  test('every job that runs on built images comes with the images job, and every image built is scanned', () => {
    for (const rule of RULES) {
      for (const job of rule.jobs) for (const needed of NEEDS[job] ?? []) expect(rule.jobs).toContain(needed)
      if (rule.jobs.includes('images')) expect(rule.jobs).toContain('image-scan')
    }
  })

  test('the monitoring images are scanned when a pin changes, not with every application change', () => {
    expect(pr(modified('infra/config/images.json'))).toContain('monitoring-images')
    for (const path of ['src/Vietstar.Server/ClientErrors.cs', 'apps/web/src/main.ts', 'infra/config/monitoring/prometheus/alerts.yml']) {
      expect(pr(modified(path))).not.toContain('monitoring-images')
    }
  })

  test('the monitoring stack runs when its own files or what the applications report change', () => {
    for (const path of ['infra/config/monitoring/alloy/monitoring.alloy', 'src/Vietstar.Hosting/HostTelemetry.cs', 'src/Vietstar.Server/ClientErrors.cs', 'src/Vietstar.Server/ClientMetrics.cs']) {
      expect(pr(modified(path))).toContain('monitoring-live')
    }
    // The engine it runs on is chosen there; the browser suite of the candidate stack still runs as well.
    for (const path of ['infra/scripts/lib/container-runtime.ps1', 'infra/scripts/lib/candidate-runtime.ps1']) {
      expect(pr(modified(path))).toEqual(expect.arrayContaining(['monitoring-live', 'web-e2e', 'blue-green']))
    }
    expect(pr(modified('src/Vietstar.Server/ClientRoutes.cs'))).toEqual(expect.arrayContaining(['monitoring-live', 'web']))
    for (const path of ['src/Vietstar.Catalog/CatalogModule.cs', 'apps/web/src/main.ts']) expect(pr(modified(path))).not.toContain('monitoring-live')
    const both = ['src/Vietstar.Catalog/CatalogModule.cs', 'src/Vietstar.Hosting/HostTelemetry.cs']
    for (const paths of [both, both.toReversed()]) expect(pr(modified(...paths))).toContain('monitoring-live')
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

  test('a push to main runs everything except the Windows job and the workflow engine trial, which follow their inputs', () => {
    const docs = plan({ event: 'push', ref: 'refs/heads/main', changes: modified('README.md') })
    expect(docs.mode).toBe('full')
    expect(jobsToRun(docs)).toEqual(JOB_IDS.filter((job) => job !== 'windows-scripts' && job !== 'workflow-trial'))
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
    const text = summary(plan({ event: 'pull_request', ref: '', changes: modified('README.md') }))
    for (const job of JOB_IDS) expect(text).toContain(`\`${job}\``)
    expect(text).toContain('| `docs` | yes | docs changed (1 file) |')
    expect(text).toContain('| `dotnet` | skipped | no affecting change |')
  })
})

// The one place that decides which CI jobs a change needs (vietstar-docs:ci-pipeline).
// Every changed path is classified by the first rule that matches it; each
// category names the jobs it affects. A path no rule matches runs everything.
// Job ids must match the job ids in .github/workflows/ci.yml (workflow.test.ts checks).

export const JOB_IDS = [
  'architecture',
  'docs',
  'workflows',
  'dotnet',
  'keycloak-theme',
  'web',
  'supply-chain',
  'codeql',
  'contracts',
  'images',
  'image-scan',
  'monitoring-images',
  'monitoring-live',
  'web-e2e',
  'blue-green',
  'infrastructure',
  'windows-scripts',
  'workflow-trial',
  'sonar',
] as const
export type Job = (typeof JOB_IDS)[number]

/**
 * Jobs that a push to main does not force. The Windows job checks the operator
 * scripts on the owner's platform only, and the workflow engine trial checks
 * code that no image contains, so on main they keep running only when their
 * inputs changed; the manual and scheduled full runs still include them.
 */
export const NOT_FORCED_ON_MAIN: readonly Job[] = ['windows-scripts', 'workflow-trial']

/**
 * Jobs that use another job's output besides the change detection (ci.yml
 * `needs`): web-e2e, blue-green, monitoring-live and image-scan take the images the images job built.
 * Every rule that plans a job also plans what it needs (plan.test.ts checks).
 */
export const NEEDS: Partial<Record<Job, readonly Job[]>> = { 'web-e2e': ['images'], 'blue-green': ['images'], 'image-scan': ['images'], 'monitoring-live': ['images'] }

/**
 * Jobs that wait for other jobs when those run, and use their output when there
 * is one, without needing them planned: sonar imports the coverage of whichever
 * of the dotnet and web jobs ran. ci.yml gates such a job on `!cancelled()`, and
 * the job itself fails when a job it waits for did not succeed (workflow.test.ts checks the wiring).
 */
export const AFTER: Partial<Record<Job, readonly Job[]>> = { sonar: ['dotnet', 'web'] }

/** The images of this commit: built once, scanned, and run by the browser suite. */
const IMAGES: readonly Job[] = ['images', 'image-scan', 'web-e2e']

export type Category =
  | 'ci'
  | 'workflows'
  | 'docs'
  | 'database'
  | 'dotnet-dependencies'
  | 'keycloak-theme-dependencies'
  | 'keycloak-theme'
  | 'web-dependencies'
  | 'contracts'
  | 'design-tokens'
  | 'layout-checks'
  | 'frontend'
  | 'backend'
  | 'dotnet-tests'
  | 'workflow-trial'
  | 'toolchain'
  | 'test-services'
  | 'demo-deployment'
  | 'candidate'
  | 'identity-realm'
  | 'monitoring'
  | 'container-engine'
  | 'operator-scripts'
  | 'infrastructure'
  | 'container'
  | 'architecture'
  | 'repository'

export interface Rule {
  category: Category
  patterns: string[]
  jobs: readonly Job[]
  why: string
}

// Ordered: the first matching rule wins, so specific paths come before the
// directories that contain them.
export const RULES: Rule[] = [
  {
    category: 'ci',
    patterns: [
      '.github/workflows/ci.yml',
      '.github/workflows/dotnet.yml',
      '.github/workflows/keycloak-theme.yml',
      '.github/workflows/web.yml',
      '.github/workflows/web-e2e.yml',
      '.github/workflows/blue-green.yml',
      '.github/workflows/images.yml',
      '.github/workflows/image-scan.yml',
      '.github/workflows/monitoring-images.yml',
      '.github/workflows/monitoring-live.yml',
      '.github/workflows/codeql.yml',
      '.github/workflows/sonar.yml',
      '.github/workflows/workflow-trial.yml',
      'scripts/ci/**',
    ],
    jobs: JOB_IDS,
    why: 'the CI pipeline and its change detection decide every other job',
  },
  {
    category: 'workflows',
    patterns: ['.github/workflows/**', '.github/zizmor.yml', '.github/codeql/**'],
    jobs: ['workflows', 'architecture', 'codeql', 'sonar'],
    why: 'other workflows (release) are linted, audited (zizmor, CodeQL) and size-checked; they do not run in CI',
  },
  {
    category: 'docs',
    patterns: ['**/*.md', 'LICENSE'],
    jobs: ['docs'],
    why: 'Markdown is read by people only: no build, test or fitness check reads it; the documentation itself is in the private repository, and the docs job refuses it here',
  },
  {
    category: 'database',
    patterns: ['src/Vietstar.Migrations/**'],
    jobs: ['architecture', 'dotnet', 'codeql', ...IMAGES, 'blue-green', 'infrastructure', 'sonar'],
    why: 'migrations run in the PostgreSQL tests, on the candidate stack (web-e2e), in the backup restore check (infrastructure) and are classified for blue-green deploys (blue-green)',
  },
  {
    category: 'dotnet-dependencies',
    patterns: ['Directory.Packages.props', '**/packages.lock.json', 'global.json', 'nuget.config', '.config/dotnet-tools.json'],
    jobs: ['architecture', 'dotnet', 'supply-chain', ...IMAGES, 'sonar'],
    why: 'the NuGet dependency graph and the SDK change every .NET build, the advisory check and the backend image',
  },
  {
    category: 'keycloak-theme-dependencies',
    patterns: ['apps/keycloak-theme/package.json', 'apps/keycloak-theme/bun.lock'],
    jobs: ['architecture', 'keycloak-theme', 'supply-chain', ...IMAGES, 'sonar'],
    why: 'the theme has its own Bun lock file, checked for known vulnerabilities and packaged into the Keycloak image',
  },
  {
    category: 'keycloak-theme',
    patterns: ['apps/keycloak-theme/**', 'docker/keycloak.Dockerfile', 'docker/keycloak.Dockerfile.dockerignore'],
    jobs: ['architecture', 'keycloak-theme', 'codeql', ...IMAGES, 'sonar'],
    why: 'the Keycloak theme is a standalone Angular project packaged into the Keycloak image the browser suite signs in on',
  },
  {
    category: 'design-tokens',
    patterns: ['packages/design-tokens/**'],
    jobs: ['architecture', 'web', 'keycloak-theme', ...IMAGES, 'sonar'],
    why: 'the shared design tokens style the frontend and the Keycloak theme',
  },
  {
    category: 'web-dependencies',
    patterns: ['package.json', 'bun.lock', '.oxfmtrc.json', '**/package.json', 'tsconfig*.json'],
    jobs: ['architecture', 'contracts', 'web', 'supply-chain', ...IMAGES, 'sonar'],
    why: 'the Bun workspace is installed by the web, contracts and browser jobs, checked for known vulnerabilities and built into the web image',
  },
  {
    category: 'contracts',
    patterns: ['contracts/**', 'buf.yaml', 'buf.gen.yaml', 'buf.lock', 'packages/api-client/**'],
    jobs: ['architecture', 'contracts', 'dotnet', 'web', ...IMAGES, 'sonar'],
    why: 'the Protobuf contracts generate the C# services and the TypeScript client',
  },
  {
    category: 'layout-checks',
    patterns: ['apps/web/e2e/visual/**', 'apps/web/e2e/playwright.visual.config.ts'],
    jobs: ['architecture', 'web', 'codeql', 'sonar'],
    why: 'the layout checks of the reference gallery and their approved pictures run in the web job only; no image contains them and the browser suite skips them',
  },
  {
    category: 'layout-checks',
    patterns: ['infra/scripts/visual-tests.ps1', 'infra/scripts/lib/visual-tests.ps1', 'infra/scripts/tests/visual-tests.tests.ps1'],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', 'sonar'],
    why: 'where task test:visual runs the layout checks on a developer machine is decided by a script tested with the operator scripts; CI runs the checks directly and no image or stack uses it',
  },
  {
    category: 'frontend',
    patterns: ['apps/web/**', 'docker/web.Dockerfile', 'docker/web.Dockerfile.dockerignore'],
    jobs: ['architecture', 'web', 'codeql', ...IMAGES, 'sonar'],
    why: 'the Angular frontend is linted, tested, built with its bundle budget, packaged into the web image and exercised in the browser suite',
  },
  {
    category: 'workflow-trial',
    patterns: ['tests/Vietstar.WorkflowTrial/**', 'tests/Vietstar.WorkflowTrial.Checks/**'],
    jobs: ['architecture', 'dotnet', 'codeql', 'sonar', 'workflow-trial'],
    why: 'the workflow engine trial (vietstar-one#256) is compiled with the backend and runs its engine in its own job; no image contains it',
  },
  {
    category: 'dotnet-tests',
    patterns: ['tests/**'],
    jobs: ['architecture', 'dotnet', 'codeql', 'sonar'],
    why: 'the .NET test projects run in the dotnet job only; they are not part of any image',
  },
  {
    category: 'backend',
    patterns: ['src/Vietstar.Server/ClientRoutes.cs'],
    jobs: ['architecture', 'dotnet', 'web', 'codeql', ...IMAGES, 'monitoring-live', 'sonar'],
    why: 'as the rule below, and a frontend test compares the routes it lists with the application',
  },
  {
    category: 'backend',
    patterns: ['src/Vietstar.Hosting/**', 'src/Vietstar.Server/Client*.cs'],
    jobs: ['architecture', 'dotnet', 'codeql', ...IMAGES, 'monitoring-live', 'sonar'],
    why: 'as the backend, and they decide the metrics, traces and log lines the monitoring stack reads',
  },
  {
    category: 'backend',
    patterns: [
      'src/**',
      'Vietstar.slnx',
      'Directory.Build.props',
      'Directory.Build.targets',
      '.editorconfig',
      'docker/backend.Dockerfile',
      'docker/backend.Dockerfile.dockerignore',
    ],
    jobs: ['architecture', 'dotnet', 'codeql', ...IMAGES, 'sonar'],
    why: 'the .NET server, worker and admin tool are built and tested directly and serve the browser suite',
  },
  {
    category: 'toolchain',
    patterns: ['mise.toml', 'Taskfile.yml', 'infra/tasks/**', '.gitattributes'],
    jobs: JOB_IDS,
    why: 'pinned tools, tasks and line endings are used by every job',
  },
  {
    category: 'test-services',
    patterns: ['infra/config/garage/**', 'infra/config/images.json'],
    jobs: ['architecture', 'infrastructure', 'monitoring-images', 'monitoring-live', ...IMAGES],
    why: 'the local, candidate and monitoring stacks pin these images, of which monitoring-images scans the monitoring ones and the Playwright image of the local layout checks, and start Garage from this configuration',
  },
  {
    category: 'identity-realm',
    patterns: ['infra/keycloak/**'],
    jobs: ['architecture', 'dotnet', 'infrastructure', ...IMAGES],
    why: 'the realm as code is imported by the identity tests and by the candidate stack',
  },
  {
    category: 'demo-deployment',
    patterns: [
      'infra/scripts/demo.ps1',
      'infra/scripts/demo/**',
      'infra/scripts/tests/blue-green-rehearsal.ps1',
      'infra/scripts/tests/load-client.ts',
      'infra/scripts/tests/session-client.ts',
      'infra/terraform/environments/demo/**',
    ],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', 'images', 'image-scan', 'blue-green', 'sonar'],
    why: 'the DEMO deploy, rollback and cleanup are rehearsed blue-green on a disposable instance with this commit\'s images',
  },
  {
    category: 'monitoring',
    patterns: [
      'infra/config/monitoring/**',
      'infra/scripts/monitoring.ps1',
      'infra/scripts/lib/alertmanager.ps1',
      'infra/scripts/lib/monitoring-runtime.ps1',
      'infra/scripts/lib/mounted-generations.ps1',
      'infra/scripts/tests/monitoring.tests.ps1',
      'infra/scripts/tests/monitoring-runtime.tests.ps1',
      'infra/terraform/environments/monitoring/**',
    ],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', 'images', 'image-scan', 'monitoring-live', 'sonar'],
    why: 'the monitoring stack is checked file by file (infrastructure) and running, against this commit\'s applications (monitoring-live)',
  },
  {
    category: 'container-engine',
    patterns: ['infra/scripts/lib/candidate-runtime.ps1', 'infra/scripts/lib/container-runtime.ps1'],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', ...IMAGES, 'blue-green', 'monitoring-live', 'sonar'],
    why: 'the candidate stack, the DEMO and the monitoring stack all choose and check their container engine here',
  },
  {
    category: 'candidate',
    patterns: [
      'infra/scripts/candidate.ps1',
      'infra/scripts/candidate/**',
      'infra/scripts/garage.ps1',
      'infra/scripts/lib/**',
      'infra/terraform/environments/candidate/**',
      'infra/terraform/modules/**',
      'infra/config/caddy/Caddyfile.candidate*',
      'infra/config/caddy/unavailable.html',
    ],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', ...IMAGES, 'blue-green', 'sonar'],
    why: 'the browser suite runs on the candidate stack these scripts, modules and edge configuration provision; the DEMO deploys with the same modules and edge',
  },
  {
    category: 'operator-scripts',
    patterns: ['infra/scripts/**', 'infra/terraform/**', 'infra/config/secrets.json'],
    jobs: ['architecture', 'infrastructure', 'windows-scripts', 'sonar'],
    why: 'the operator scripts and Terraform roots run on Linux and on the Windows hosts',
  },
  {
    category: 'infrastructure',
    patterns: ['infra/**'],
    jobs: ['architecture', 'infrastructure'],
    why: 'other infrastructure configuration (Caddy) is checked by the infrastructure job',
  },
  {
    category: 'container',
    patterns: ['.dockerignore'],
    jobs: ['architecture'],
    why: 'the deny-all fallback for builds without their own allow-list; no image uses it',
  },
  {
    category: 'architecture',
    patterns: ['scripts/perf/**'],
    jobs: ['workflows', 'architecture', 'codeql', 'sonar'],
    why: 'the performance harness is not run in CI (its numbers depend on the machine); its statistics tests run with the CI script tests',
  },
  {
    category: 'architecture',
    patterns: ['scripts/fitness/**', 'knip.jsonc'],
    jobs: ['architecture', 'codeql', 'sonar'],
    why: 'the architecture fitness and dead-code checks themselves',
  },
  {
    category: 'repository',
    patterns: ['.gitignore', '.graphifyignore', '.claude/**', '.codex/**'],
    jobs: ['architecture'],
    why: 'ignore files and local agent settings only change which files are tracked',
  },
]

const compiled = RULES.map((rule) => ({ rule, globs: rule.patterns.map((p) => new Bun.Glob(p)) }))

/** The rule that classifies a path, or `null` for an unknown path. */
export function ruleFor(path: string): Rule | null {
  return compiled.find(({ globs }) => globs.some((g) => g.match(path)))?.rule ?? null
}

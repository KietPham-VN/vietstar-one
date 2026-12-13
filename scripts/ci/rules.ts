// The one place that decides which CI jobs a change needs (docs/infrastructure/ci-pipeline.md).
// Every changed path is classified by the first rule that matches it; each
// category names the jobs it affects. A path no rule matches runs everything.
// Job ids must match the job ids in .github/workflows/ci.yml (rules.test.ts checks).

export const JOB_IDS = [
  'architecture',
  'docs',
  'workflows',
  'rust',
  'dotnet',
  'keycloak-theme',
  'web-angular',
  'supply-chain',
  'contracts-and-web',
  'web-e2e',
  'infrastructure',
  'windows-scripts',
] as const
export type Job = (typeof JOB_IDS)[number]

export const ALL: readonly Job[] = JOB_IDS

/**
 * Jobs that a push to main does not force. Windows runner minutes cost twice
 * as much, so that job keeps running only when its inputs changed on main; the
 * manual and scheduled full runs still include it.
 */
export const NOT_FORCED_ON_MAIN: readonly Job[] = ['windows-scripts']

export type Category =
  | 'ci'
  | 'workflows'
  | 'docs'
  | 'database'
  | 'rust-dependencies'
  | 'web-dependencies'
  | 'web-gateway'
  | 'contracts'
  | 'frontend'
  | 'backend'
  | 'dotnet'
  | 'keycloak-theme'
  | 'web-angular'
  | 'toolchain'
  | 'test-services'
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
    patterns: ['.github/workflows/ci.yml', '.github/workflows/dotnet.yml', '.github/workflows/keycloak-theme.yml', '.github/workflows/web-angular.yml', 'scripts/ci/**'],
    jobs: ALL,
    why: 'the CI pipeline and its change detection decide every other job',
  },
  {
    category: 'workflows',
    patterns: ['.github/workflows/**'],
    jobs: ['workflows', 'architecture'],
    why: 'other workflows (release) are linted and size-checked; they do not run in CI',
  },
  {
    category: 'docs',
    patterns: ['docs/**', '**/*.md'],
    jobs: ['docs'],
    why: 'Markdown is read by people only: no build, test or fitness check reads it',
  },
  {
    category: 'database',
    patterns: ['crates/database/migrations/**'],
    jobs: ['architecture', 'rust', 'web-e2e', 'infrastructure'],
    why: 'migrations run in the PostgreSQL integration tests, the release migration command (web-e2e) and the backup restore check (infrastructure)',
  },
  {
    category: 'rust-dependencies',
    patterns: ['Cargo.lock', '**/Cargo.toml', 'rust-toolchain.toml', 'deny.toml', '.cargo/**'],
    jobs: ['architecture', 'rust', 'supply-chain', 'web-e2e'],
    why: 'the dependency graph and toolchain change every Rust build and the supply-chain policy',
  },
  {
    category: 'web-dependencies',
    patterns: ['package.json', 'bun.lock', 'vite.config.ts', '**/package.json', 'tsconfig*.json'],
    jobs: ['architecture', 'contracts-and-web', 'rust', 'web-angular', 'web-e2e'],
    why: 'the Bun workspace is installed by the web jobs and by the rust job for its gRPC-Web smoke test',
  },
  {
    category: 'web-gateway',
    patterns: ['apps/web/vite.config.ts', 'apps/web/scripts/rpc-smoke.ts'],
    jobs: ['architecture', 'contracts-and-web', 'rust', 'web-e2e'],
    why: 'the Vite proxy and the gRPC-Web smoke script also run in the rust job',
  },
  {
    category: 'contracts',
    patterns: ['contracts/**', 'buf.yaml', 'buf.gen.yaml', 'buf.lock', 'packages/api-client/**'],
    jobs: ['architecture', 'contracts-and-web', 'rust', 'dotnet', 'web-angular', 'web-e2e'],
    why: 'the Protobuf contracts generate the Rust services, the C# services and the TypeScript client',
  },
  {
    category: 'web-angular',
    patterns: ['apps/web-ng/**', 'docker/web.Dockerfile', 'docker/web.Dockerfile.dockerignore'],
    jobs: ['architecture', 'web-angular'],
    why: 'the Angular web candidate is linted, tested, built with its bundle budget and packaged into the web image',
  },
  {
    category: 'web-angular',
    patterns: ['packages/design-tokens/**'],
    jobs: ['architecture', 'web-angular', 'keycloak-theme'],
    why: 'the shared design tokens style the Angular web candidate and the Keycloak theme',
  },
  {
    category: 'frontend',
    patterns: ['apps/web/**', 'packages/**'],
    jobs: ['architecture', 'contracts-and-web', 'web-e2e'],
    why: 'the web app and shared UI are built, unit tested and exercised in the browser suite',
  },
  {
    category: 'backend',
    patterns: ['apps/server/**', 'apps/admin/**', 'apps/worker/**', 'crates/**'],
    jobs: ['architecture', 'rust', 'web-e2e'],
    why: 'Rust services are tested directly and serve the browser suite',
  },
  {
    category: 'keycloak-theme',
    patterns: ['apps/keycloak-theme/**', 'docker/keycloak.Dockerfile', 'docker/keycloak.Dockerfile.dockerignore'],
    jobs: ['architecture', 'keycloak-theme'],
    why: 'the Keycloak theme is a standalone Angular project packaged into the Keycloak image',
  },
  {
    category: 'dotnet',
    patterns: [
      'src/**',
      'tests/**',
      'Vietstar.slnx',
      'Directory.Build.props',
      'Directory.Build.targets',
      'Directory.Packages.props',
      'global.json',
      '.editorconfig',
      '.config/dotnet-tools.json',
      'docker/backend.Dockerfile',
      'docker/backend.Dockerfile.dockerignore',
    ],
    jobs: ['architecture', 'dotnet'],
    why: 'the .NET migration candidate (server, worker, admin, modules and their tests) builds and tests on its own',
  },
  {
    category: 'toolchain',
    patterns: ['mise.toml', 'Taskfile.yml', 'infra/tasks/**', '.gitattributes'],
    jobs: ALL,
    why: 'pinned tools, tasks and line endings are used by every job',
  },
  {
    category: 'test-services',
    patterns: ['infra/config/garage/**', 'infra/config/images.json'],
    jobs: ['architecture', 'infrastructure', 'web-e2e'],
    why: 'the browser suite starts Garage from this configuration and pins the same images',
  },
  {
    category: 'operator-scripts',
    patterns: ['infra/scripts/**', 'infra/terraform/**', 'infra/config/secrets.json'],
    jobs: ['architecture', 'infrastructure', 'windows-scripts'],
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
    patterns: ['Dockerfile', '.dockerignore'],
    jobs: ['architecture'],
    why: 'the release workflow builds and scans the image; CI checks its image pins',
  },
  {
    category: 'architecture',
    patterns: ['scripts/fitness/**', 'sgconfig.yml'],
    jobs: ['architecture'],
    why: 'the architecture fitness checks themselves',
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

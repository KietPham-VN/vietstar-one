// F8 — public surface (advisory) and F9 — unused .NET dependencies.
//   bun scripts/fitness/surface.ts [--advisory]
// Public types are counted per production project (src/*): top-level and
// nested `public` class, record, struct, interface, enum and delegate
// declarations. Growth is reported, never failed: a new public type is often
// legitimate. Layering and domain purity are checked by
// tests/Vietstar.Architecture.Tests on the compiled assemblies.
// An unused dependency fails unless --advisory, and so does a central version
// (Directory.Packages.props) that no project references and no lock file pins.

import { fail, loadBaseline, read, report, trackedFiles } from './common'

const advisory = process.argv.includes('--advisory')
const baseline = loadBaseline() as ReturnType<typeof loadBaseline> & { publicSurface?: Record<string, number> }
const recorded = baseline.publicSurface ?? {}
const lines: string[] = []
const problems: string[] = []

const tracked = trackedFiles()
const projects = tracked
  .map((f) => f.match(/^src\/([^/]+)\/\1\.csproj$/)?.[1])
  .filter((name): name is string => !!name)
  .sort((a, b) => (a < b ? -1 : Number(a > b)))
// Hand-written sources of a project; EF Core migrations are generated and the
// Contracts project generates its code from contracts/proto at build time.
const sources = (project: string) =>
  tracked.filter((f) => f.startsWith(`src/${project}/`) && f.endsWith('.cs') && !/\/Migrations\//.test(f.slice(project.length + 5)))

// Spaces and tabs only: a declaration line never wraps, and \s under the m flag backtracks across blank lines.
const PUBLIC_TYPE = /^[ \t]*public[ \t]+(?:(?:sealed|static|abstract|partial|readonly|ref|unsafe|required|new)[ \t]+)*(?:class|record(?:[ \t]+(?:class|struct))?|struct|interface|enum|delegate)\b/gm
lines.push('| Project | Public types | Recorded | Change |', '|---|---|---|---|')
for (const project of projects) {
  const count = sources(project).reduce((n, f) => n + (read(f).match(PUBLIC_TYPE)?.length ?? 0), 0)
  const before = recorded[project]
  const change = before === undefined ? 'new' : count - before
  lines.push(`| ${project} | ${count} | ${before ?? '—'} | ${change === 0 ? '' : change} |`)
}

// Unused dependencies. A project reference is used when the referenced
// project's namespace appears in the project's sources. A package reference is
// used when its evidence (a namespace or an API only that package provides)
// appears; analyzers and build-only packages need none. A package that is not
// listed here fails, so a new dependency is added together with its evidence.
const BUILD_ONLY = new Set(['Mediator.SourceGenerator', 'Grpc.Tools', 'Microsoft.EntityFrameworkCore.Design'])
const EVIDENCE: Record<string, RegExp> = {
  'Mediator.Abstractions': /\busing Mediator;/,
  FluentValidation: /\busing FluentValidation;/,
  'FluentValidation.DependencyInjectionExtensions': /\bAddValidatorsFromAssembl/,
  'AWSSDK.S3': /\bAmazon\.S3\b/,
  'Magick.NET-Q8-AnyCPU': /\bImageMagick\b/,
  Npgsql: /\busing Npgsql;/,
  'Npgsql.EntityFrameworkCore.PostgreSQL': /\bUseNpgsql\b/,
  'Microsoft.EntityFrameworkCore.Relational': /\bMicrosoft\.EntityFrameworkCore\b/,
  'Microsoft.Extensions.Hosting': /\b(Microsoft\.Extensions\.Hosting|BackgroundService|IHostedService|Host\.CreateApplicationBuilder)\b/,
  'Microsoft.Extensions.Logging.Console': /\bMicrosoft\.Extensions\.Logging\.Console\b/,
  'Microsoft.AspNetCore.DataProtection.EntityFrameworkCore': /\bIDataProtectionKeyContext\b/,
  'Microsoft.Extensions.Http': /\b(AddHttpClient|IHttpClientFactory)\b/,
  'Microsoft.AspNetCore.Authentication.OpenIdConnect': /\bOpenIdConnect\b/,
  'OpenTelemetry.Extensions.Hosting': /\bAddOpenTelemetry\(/,
  'OpenTelemetry.Exporter.OpenTelemetryProtocol': /\bAddOtlpExporter\(/,
  'Grpc.AspNetCore': /\bAddGrpc\(/,
  'Grpc.AspNetCore.Web': /\b(UseGrpcWeb|GrpcWebOptions)\b/,
  'Grpc.AspNetCore.Server.Reflection': /\b(AddGrpcReflection|MapGrpcReflectionService)\b/,
  'Grpc.AspNetCore.HealthChecks': /\b(AddGrpcHealthChecks|MapGrpcHealthChecksService)\b/,
}
// Projects whose namespace differs from their name: the generated services use the Protobuf packages.
const PROJECT_EVIDENCE: Record<string, RegExp> = {
  'Vietstar.Contracts': /\bVietstar\.(System|Identity|Catalog|Operations)\.V1\b/,
}
// Generated from contracts/proto at build time: the packages serve the generated code.
const GENERATED = new Set(['Vietstar.Contracts'])

for (const project of projects) {
  if (GENERATED.has(project)) continue
  const manifest = read(`src/${project}/${project}.csproj`)
  const code = sources(project).map(read).join('\n')
  for (const [, path] of manifest.matchAll(/<ProjectReference Include="([^"]+)"/g)) {
    const file = path.replaceAll('\\', '/').split('/').at(-1) ?? ''
    const name = file.endsWith('.csproj') ? file.slice(0, -'.csproj'.length) : undefined
    if (name && !(PROJECT_EVIDENCE[name] ?? new RegExp(`\\b${name.replaceAll('.', '\\.')}\\b`)).test(code)) {
      problems.push(`${project}: project reference \`${name}\` is not used in src/${project}`)
    }
  }
  for (const [, name] of manifest.matchAll(/<PackageReference Include="([^"]+)"/g)) {
    if (BUILD_ONLY.has(name)) continue
    const evidence = EVIDENCE[name]
    if (!evidence) problems.push(`${project}: package \`${name}\` has no usage evidence in scripts/fitness/surface.ts; add it`)
    else if (!evidence.test(code)) problems.push(`${project}: package \`${name}\` is not used in src/${project}`)
  }
}

// Central versions. With transitive pinning, a version no project references
// may still pin a transitive package: the lock files record it as CentralTransitive.
// Directory.Build.targets adds the references every test project shares (code coverage).
const manifests = tracked
  .filter((f) => /^(src|tests)\/[^/]+\/[^/]+\.csproj$/.test(f) || f === 'Directory.Build.targets')
  .map(read)
  .join('\n')
const locks = tracked.filter((f) => /^(src|tests)\/[^/]+\/packages\.lock\.json$/.test(f)).map(read)
for (const [, name] of read('Directory.Packages.props').matchAll(/<PackageVersion Include="([^"]+)"/g)) {
  const referenced = manifests.includes(`<PackageReference Include="${name}"`)
  const pinned = locks.some((lock) => {
    const resolved = Object.values(JSON.parse(lock).dependencies as Record<string, Record<string, { type?: string }>>)
    return resolved.some((packages) => packages[name]?.type === 'CentralTransitive')
  })
  if (!referenced && !pinned) problems.push(`Directory.Packages.props: \`${name}\` is neither referenced nor a transitive pin`)
}

report('Public surface (F8) and dependencies (F9)', [
  ...lines,
  '',
  `${problems.length} unused dependencies.`,
  ...problems.map((p) => `- ${p}`),
])
fail(advisory, problems)

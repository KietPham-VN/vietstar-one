// Known vulnerabilities in the NuGet packages of Vietstar.slnx, direct and
// transitive (task verify:deps; the supply-chain CI job). The build already
// fails on them through NuGet audit (Directory.Build.props); this check also
// runs on the weekly schedule, so an advisory published after the last build
// is reported without a code change. Needs the .NET SDK and network access to
// the NuGet advisory database; never any credential.
//   bun scripts/ci/nuget-audit.ts

import { fileURLToPath } from 'node:url'

interface Vulnerability {
  severity: string
  advisoryurl: string
}
interface Package {
  id: string
  resolvedVersion: string
  vulnerabilities?: Vulnerability[]
}
interface Report {
  problems?: { project?: string; level: string; text: string }[]
  projects: { path: string; frameworks?: { topLevelPackages?: Package[]; transitivePackages?: Package[] }[] }[]
}

const run = Bun.spawnSync(['dotnet', 'list', 'Vietstar.slnx', 'package', '--vulnerable', '--include-transitive', '--format', 'json'], {
  cwd: fileURLToPath(new URL('../../', import.meta.url)),
  stdout: 'pipe',
  stderr: 'inherit',
})
if (run.exitCode !== 0) {
  console.error(run.stdout.toString())
  console.error(`dotnet list package --vulnerable failed (exit ${run.exitCode})`)
  process.exit(2)
}

const report = JSON.parse(run.stdout.toString()) as Report
const findings = new Set<string>()
for (const project of report.projects) {
  for (const framework of project.frameworks ?? []) {
    for (const pkg of [...(framework.topLevelPackages ?? []), ...(framework.transitivePackages ?? [])]) {
      for (const v of pkg.vulnerabilities ?? []) findings.add(`${pkg.id} ${pkg.resolvedVersion}: ${v.severity} ${v.advisoryurl}`)
    }
  }
}
const errors = (report.problems ?? []).filter((p) => p.level === 'error')

for (const problem of errors) console.error(`error: ${problem.text}`)
console.log(`${report.projects.length} projects checked; ${findings.size} vulnerable package versions.`)
// Code-unit order, as sort() without a compare function gives, independent of the locale.
for (const finding of [...findings].sort((a, b) => (a < b ? -1 : Number(a > b)))) console.log(`- ${finding}`)
process.exit(findings.size || errors.length ? 1 : 0)

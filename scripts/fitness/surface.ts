// F8 — public surface (advisory) and F9 — unused Rust dependencies.
//   bun scripts/fitness/surface.ts [--advisory]
// Public items are counted from the syntax tree (ast-grep `visibility_modifier`
// nodes that are exactly `pub`) and from Bun's parser for packages/ui exports.
// Growth is reported, never failed: a new public item is often legitimate.
// An unused dependency fails unless --advisory.

import { fail, loadBaseline, read, report, trackedFiles, workspaceCrates } from './common'

const advisory = process.argv.includes('--advisory')
const baseline = loadBaseline() as ReturnType<typeof loadBaseline> & { publicSurface?: Record<string, number> }
const recorded = baseline.publicSurface ?? {}
const lines: string[] = []
const problems: string[] = []

// Rust `pub` items per crate.
const rule = 'id: pub\nlanguage: rust\nrule:\n  kind: visibility_modifier\n  regex: ^pub$\n'
const scan = Bun.spawnSync(['ast-grep', 'scan', '--inline-rules', rule, '--json=compact', 'apps', 'crates'], { stdout: 'pipe' })
if (scan.exitCode !== 0 && scan.stdout.length === 0) {
  console.error('ast-grep is required (mise install ast-grep)')
  process.exit(2)
}
const matches = JSON.parse(scan.stdout.toString() || '[]') as { file: string }[]
const crates = workspaceCrates()
const counts: Record<string, number> = {}
for (const m of matches) {
  const file = m.file.replaceAll('\\', '/')
  if (/\/(tests|examples)\//.test(file)) continue
  const crate = crates.find((c) => file.startsWith(`${c.dir}/`))
  if (crate) counts[crate.name] = (counts[crate.name] ?? 0) + 1
}

// packages/ui exports.
const uiExports = new Bun.Transpiler({ loader: 'ts' }).scan(read('packages/ui/src/index.ts')).exports
counts['@vietstar/ui'] = uiExports.length

lines.push('| Package | Public items | Recorded | Change |', '|---|---|---|---|')
for (const [name, count] of Object.entries(counts).sort()) {
  const before = recorded[name]
  const change = before === undefined ? 'new' : count - before
  lines.push(`| ${name} | ${count} | ${before ?? '—'} | ${change === 0 ? '' : change} |`)
}

// Unused dependencies: every [dependencies] entry must be named in the crate's Rust sources.
// Generated code and derive-only dependencies are listed with their reason.
const IMPLICIT: Record<string, string> = {
  prost: 'used by generated protobuf code',
  'tonic-prost': 'used by generated protobuf code',
}
const files = trackedFiles().filter((f) => f.endsWith('.rs'))
for (const { name, dir, manifest } of crates) {
  const code = files.filter((f) => f.startsWith(`${dir}/`)).map(read).join('\n')
  for (const dep of Object.keys(manifest.dependencies ?? {})) {
    if (IMPLICIT[dep]) continue
    const ident = dep.replaceAll('-', '_')
    if (!new RegExp(`\\b${ident}\\b`).test(code)) problems.push(`${name}: dependency \`${dep}\` is not referenced in ${dir}`)
  }
}

report('Public surface (F8) and dependencies (F9)', [
  ...lines,
  '',
  `${problems.length} unused dependencies.`,
  ...problems.map((p) => `- ${p}`),
])
fail(advisory, problems)

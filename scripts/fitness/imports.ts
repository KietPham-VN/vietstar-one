// F7 — frontend import layering and cycles in the Angular application
// (apps/web) and the shared packages. Imports come from Bun's TypeScript
// parser (Transpiler.scanImports), not from regular expressions. The same
// boundaries are ESLint rules in apps/web/eslint.config.js; this check needs no
// installed packages and also finds cycles.
//   bun scripts/fitness/imports.ts [--advisory]

import { dirname, posix } from 'node:path'
import { fail, read, report, trackedFiles } from './common'

const advisory = process.argv.includes('--advisory')
const scanner = new Bun.Transpiler({ loader: 'ts' })

const sources = trackedFiles().filter(
  (f) => /^(apps\/web\/src|packages\/api-client\/src|packages\/design-tokens\/src)\//.test(f) && f.endsWith('.ts') && !f.includes('/gen/'),
)
const known = new Set(sources)

function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = posix.normalize(posix.join(dirname(from), spec))
  for (const candidate of [base, `${base}.ts`, `${base}/index.ts`]) {
    if (known.has(candidate)) return candidate
  }
  return null
}

const problems: string[] = []
const graph = new Map<string, string[]>()

// Layering rules: [importer pattern, forbidden import pattern, reason, applies to
// static imports only]. A dynamic import() becomes its own chunk, so it keeps
// the target out of the importer's chunk.
const RULES: [RegExp, RegExp, string, boolean?][] = [
  [/^apps\/web\/src\/app\/core\//, /\/features\//, 'core/ is infrastructure and never imports features/'],
  [/^apps\/web\/src\/app\/shared\//, /\/features\//, 'shared/ is presentation only and never imports features/'],
  [/^apps\/web\/src\/app\/shared\//, /^@vietstar\/api-client/, 'shared UI gets its data through inputs, never from the API client'],
  [/^packages\//, /(?:^@vietstar\/web\b)|(?:apps\/web\/)/, 'the shared packages never import the application'],
  [
    /^apps\/web\/src\/app\/(app\.routes|app\.config|app)\.ts$/,
    /(^|\/)(staff\.routes|features\/(shell|identity|operations|pos|catalog\/(?!index)))/,
    'staff code stays out of the public entry chunk (load it with import())',
    true,
  ],
]

for (const file of sources) {
  const code = read(file)
  const imports = scanner.scanImports(code)
  const edges: string[] = []
  for (const { path: spec, kind } of imports) {
    const target = resolve(file, spec)
    if (target) edges.push(target)
    for (const [who, what, why, staticOnly] of RULES) {
      if (staticOnly && kind === 'dynamic-import') continue
      if (who.test(file) && (what.test(spec) || (target !== null && what.test(target)))) {
        problems.push(`${file} imports ${spec}: ${why}`)
      }
    }
  }
  graph.set(file, edges)
}

// Feature folders talk to each other only through their index.ts.
for (const [file, edges] of graph) {
  const own = file.match(/^apps\/web\/src\/app\/features\/([^/]+)\//)?.[1]
  for (const target of edges) {
    const other = target.match(/^apps\/web\/src\/app\/features\/([^/]+)\/(.+)$/)
    if (own && other && other[1] !== own && other[2] !== 'index.ts') {
      problems.push(`${file} imports ${target}: use features/${other[1]}/index.ts`)
    }
  }
}

const state = new Map<string, number>()
const cycles = new Set<string>()
function visit(node: string, stack: string[]): void {
  state.set(node, 1)
  for (const dep of graph.get(node) ?? []) {
    if (state.get(dep) === 1) cycles.add([...stack.slice(stack.indexOf(dep)), dep].join(' -> '))
    else if (!state.has(dep)) visit(dep, [...stack, dep])
  }
  state.set(node, 2)
}
for (const file of graph.keys()) if (!state.has(file)) visit(file, [file])
for (const cycle of cycles) problems.push(`import cycle: ${cycle}`)

report('Frontend imports (F7)', [
  `${sources.length} modules, ${[...graph.values()].reduce((n, e) => n + e.length, 0)} relative imports, ${cycles.size} cycles; ${problems.length} problems.`,
  ...problems.map((p) => `- ${p}`),
])
fail(advisory, problems)

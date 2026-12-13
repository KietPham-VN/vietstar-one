// F7 — frontend import layering and cycles. Imports come from Bun's
// TypeScript parser (Transpiler.scanImports), not from regular expressions.
//   bun scripts/fitness/imports.ts [--advisory]

import { dirname, posix } from 'node:path'
import { fail, read, report, trackedFiles } from './common'

const advisory = process.argv.includes('--advisory')
const scanner = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }

const sources = trackedFiles().filter(
  (f) => /^(apps\/web\/src|packages\/ui\/src|packages\/api-client\/src)\//.test(f) && /\.tsx?$/.test(f) && !f.includes('/gen/'),
)
const known = new Set(sources)

function resolve(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = posix.normalize(posix.join(dirname(from), spec))
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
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
  [/^packages\/ui\//, /^(@vietstar\/api-client|@connectrpc\/|@tanstack\/react-query|react-i18next|i18next)/, 'packages/ui stays free of API clients, server state and translations'],
  [/^packages\/ui\//, /apps\/web/, 'packages/ui never imports the app'],
  [/^apps\/web\/src\/lib\//, /\/(components|pages|features|auth)\//, 'lib/ is infrastructure and never imports UI'],
  [/^apps\/web\/src\/router\.tsx$/, /features\/shell\//, 'the authenticated shell stays out of the public entry chunk (load it with import())', true],
]

for (const file of sources) {
  const code = read(file)
  const imports = scanner[file.endsWith('.tsx') ? 'tsx' : 'ts'].scanImports(code)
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
  const own = file.match(/^apps\/web\/src\/features\/([^/]+)\//)?.[1]
  for (const target of edges) {
    const other = target.match(/^apps\/web\/src\/features\/([^/]+)\/(.+)$/)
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

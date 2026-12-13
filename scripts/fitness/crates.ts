// F5 — Rust crate dependency direction and cycles, from the Cargo manifests
// (exact: no source parsing, no cargo invocation).
//   bun scripts/fitness/crates.ts [--advisory]

import { fail, read, report, trackedFiles, workspaceCrates } from './common'

const advisory = process.argv.includes('--advisory')

// Layers, lowest first. A crate may depend only on crates in its own or a lower
// layer, plus the explicit exceptions below.
const LAYER: Record<string, number> = {
  'vietstar-shared-kernel': 0,
  'vietstar-observability': 1,
  'vietstar-application': 1,
  'vietstar-database': 2,
  'vietstar-idempotency': 2,
  'vietstar-outbox': 3,
  'vietstar-identity': 4, // module crates
  'vietstar-catalog': 4,
  'vietstar-transport-grpc': 5, // adapters
  'vietstar-server': 6, // composition roots
  'vietstar-worker': 6,
  'vietstar-admin': 6,
  'vietstar-foundation-tests': 6,
  'vietstar-test-support': 6,
}
const MODULES = new Set(Object.entries(LAYER).filter(([, l]) => l === 4).map(([n]) => n))
// Modules depend on each other only through identity's authorization API
// (ADR 0004: one permission catalog). Any other module-to-module edge fails.
const ALLOWED_MODULE_EDGES = new Set(['vietstar-catalog -> vietstar-identity'])

const crates = workspaceCrates()
const names = new Set(crates.map((c) => c.name))
const problems: string[] = []
const graph = new Map<string, string[]>()

for (const { name, manifest } of crates) {
  const deps = Object.keys(manifest.dependencies ?? {}).filter((d) => names.has(d))
  graph.set(name, deps)
  if (LAYER[name] === undefined) {
    problems.push(`${name}: not assigned to a layer in scripts/fitness/crates.ts`)
    continue
  }
  for (const dep of deps) {
    const edge = `${name} -> ${dep}`
    if (MODULES.has(name) && MODULES.has(dep)) {
      if (!ALLOWED_MODULE_EDGES.has(edge)) problems.push(`${edge}: modules may not depend on each other`)
    } else if ((LAYER[dep] ?? 99) > LAYER[name]) {
      problems.push(`${edge}: depends on a higher layer (${LAYER[dep]} > ${LAYER[name]})`)
    }
  }
}

// Cycle detection over normal dependencies (Cargo forbids most, but a
// dev-dependency cycle through test helpers is allowed and not checked here).
const state = new Map<string, number>()
function visit(node: string, stack: string[]): void {
  state.set(node, 1)
  for (const dep of graph.get(node) ?? []) {
    if (state.get(dep) === 1) problems.push(`cycle: ${[...stack.slice(stack.indexOf(dep)), dep].join(' -> ')}`)
    else if (!state.has(dep)) visit(dep, [...stack, dep])
  }
  state.set(node, 2)
}
for (const name of graph.keys()) if (!state.has(name)) visit(name, [name])

// The allowed module edge goes through identity's authorization contract
// only: another module's sources may name `vietstar_identity::access` and
// nothing else of identity (its tests may set identity up directly).
const sources = trackedFiles().filter((f) => f.endsWith('.rs'))
for (const { name, dir } of crates) {
  if (!MODULES.has(name) || name === 'vietstar-identity') continue
  for (const file of sources.filter((f) => f.startsWith(`${dir}/src/`))) {
    for (const match of read(file).matchAll(/vietstar_identity::(\w+)/g)) {
      if (match[1] !== 'access') problems.push(`${file}: uses vietstar_identity::${match[1]}; import from vietstar_identity::access`)
    }
  }
}

report('Crate boundaries (F5)', [
  `${crates.length} crates, ${[...graph.values()].reduce((n, d) => n + d.length, 0)} internal dependencies; ${problems.length} problems.`,
  ...problems.map((p) => `- ${p}`),
])
fail(advisory, problems)

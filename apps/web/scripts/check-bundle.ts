// Post-build check of what every visitor downloads first: the entry script in
// dist/index.html plus the chunks it preloads. It fails when that JavaScript
// grows past the budget, or when code that only staff screens need (the
// authenticated shell, forms, tables, toasts) slips back into it.
//
// Usage: bun run build && bun run check:bundle

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

/**
 * Initial JavaScript, gzip -9, in bytes. Set from the measured 192.8 kB
 * (December 2026) plus about 10 %; raise it deliberately, never silently.
 */
const INITIAL_GZIP_BUDGET = 212_000

/** Strings that exist only in code the public website must not load. */
const STAFF_ONLY_MARKERS: Record<string, string> = {
  'vietstar.sidebar-collapsed': 'the authenticated application shell',
  DropdownMenu: 'Radix dropdown menus (user menu)',
  asyncDebounceMs: 'TanStack Form (sign-in and staff forms)',
  getCoreRowModel: 'TanStack Table (staff tables)',
  'data-sonner-toaster': 'toast notifications',
}

const dist = join(import.meta.dirname, '..', 'dist')
const html = readFileSync(join(dist, 'index.html'), 'utf8')
const initial = [
  ...html.matchAll(/<script[^>]+type="module"[^>]+src="\/(assets\/[^"]+\.js)"/g),
  ...html.matchAll(/<link[^>]+rel="modulepreload"[^>]+href="\/(assets\/[^"]+\.js)"/g),
].map((match) => match[1])

const failures: string[] = []
if (!initial.some((file) => /\/index-[\w-]+\.js$/.test(file))) failures.push('dist/index.html has no entry script')

let raw = 0
let gzip = 0
const initialSource: string[] = []
for (const file of new Set(initial)) {
  const content = readFileSync(join(dist, file))
  const size = gzipSync(content, { level: 9 }).length
  raw += content.length
  gzip += size
  initialSource.push(content.toString('utf8'))
  console.log(`${file.padEnd(44)} ${String(content.length).padStart(9)} B  ${String(size).padStart(8)} B gzip`)
}
console.log(
  `${'initial JavaScript'.padEnd(44)} ${String(raw).padStart(9)} B  ${String(gzip).padStart(8)} B gzip (budget ${INITIAL_GZIP_BUDGET})`,
)

if (gzip > INITIAL_GZIP_BUDGET) {
  failures.push(`initial JavaScript is ${gzip} B gzip, over the ${INITIAL_GZIP_BUDGET} B budget`)
}

const lazySource = readdirSync(join(dist, 'assets'))
  .filter((file) => file.endsWith('.js') && !initial.includes(`assets/${file}`))
  .map((file) => readFileSync(join(dist, 'assets', file), 'utf8'))
for (const [marker, what] of Object.entries(STAFF_ONLY_MARKERS)) {
  if (initialSource.some((source) => source.includes(marker))) {
    failures.push(`${what} is in the initial JavaScript (found "${marker}")`)
  } else if (!lazySource.some((source) => source.includes(marker))) {
    // A marker that no longer exists anywhere would make this check pass vacuously.
    failures.push(`marker "${marker}" for ${what} was not found in any chunk; update STAFF_ONLY_MARKERS`)
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`check:bundle: ${failure}`)
  process.exit(1)
}
console.log('check:bundle: ok')

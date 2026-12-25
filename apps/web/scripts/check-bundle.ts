// Bundle budget for the public website (run after `bun run build`: the
// production configuration writes dist/web/browser-stats.json):
// - the initial JavaScript (main plus its static imports) must stay within
//   INITIAL_JS_GZIP_BUDGET bytes gzipped (level 9);
// - all the JavaScript of the public website together (the initial chunks, every site route and their static
//   imports) within PUBLIC_JS_GZIP_BUDGET, and the stylesheets within STYLES_GZIP_BUDGET: a dependency that slips
//   into a lazy chunk or the stylesheet does not show in the initial figure;
// - the JavaScript a public page loads (the initial chunks plus each site route
//   and their static imports) must not contain NG-ZORRO (its table, form and
//   dropdown included) nor any staff feature code;
// - no JavaScript file at all may contain the development call log
//   (src/app/core/api/rpc-debug.ts, loaded behind ngDevMode) nor anything of src/testing, where the test harness and
//   the reference gallery live (docs/design/screen-patterns.md).
// Never raise the budget to make a change pass: report and shrink instead.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const INITIAL_JS_GZIP_BUDGET = 212_000
// Measured 232,240 and 34,611 bytes on 2026-12-22 (docs/audits/application-performance-phase-2-results.md).
const PUBLIC_JS_GZIP_BUDGET = 240_000
// The stylesheet budget went from 36,000 to 39,000 on 2026-12-23 with the owner's approval, for NG-ZORRO's date
// picker (measured 38,237 with it).
const STYLES_GZIP_BUDGET = 39_000

interface Output {
  entryPoint?: string
  imports?: { path: string; kind: string }[]
  inputs?: Record<string, unknown>
}

const root = join(import.meta.dirname, '..')
const browser = join(root, 'dist', 'web', 'browser')
const statsFile = join(root, 'dist', 'web', 'browser-stats.json')
const stats = JSON.parse(readFileSync(statsFile, 'utf8')) as { outputs: Record<string, Output> }
const outputs = new Map(Object.entries(stats.outputs).filter(([file]) => file.endsWith('.js')))

/** `files` and every chunk they import statically. */
function closure(files: Iterable<string>): Set<string> {
  const seen = new Set<string>()
  const queue = [...files]
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue
    seen.add(file)
    for (const dependency of outputs.get(file)?.imports ?? []) {
      if (dependency.kind === 'import-statement') queue.push(dependency.path)
    }
  }
  return seen
}

const main = [...outputs].find(([, output]) => output.entryPoint === 'src/main.ts')?.[0]
if (!main) throw new Error(`no main entry in ${statsFile}`)
const initial = closure([main])
const siteRoutes = [...outputs].filter(([, output]) => output.entryPoint?.startsWith('src/app/features/site/')).map(([file]) => file)
const publicFiles = closure([...initial, ...siteRoutes])

const gzipped = (file: string) => gzipSync(readFileSync(join(browser, file)), { level: 9 }).length
const initialBytes = [...initial].reduce((sum, file) => sum + gzipped(file), 0)
const publicBytes = [...publicFiles].reduce((sum, file) => sum + gzipped(file), 0)
const styleBytes = readdirSync(browser)
  .filter((file) => file.endsWith('.css'))
  .reduce((sum, file) => sum + gzipped(file), 0)

const FORBIDDEN = [
  /node_modules\/(.*\/)?(ng-zorro-antd|@ant-design)\//,
  /^src\/app\/features\/(shell|identity|catalog|auth)\//,
  /^src\/app\/staff\.routes\.ts$/,
]
const violations: string[] = []
for (const file of publicFiles) {
  for (const input of Object.keys(outputs.get(file)?.inputs ?? {})) {
    const path = input.replaceAll('\\', '/')
    if (FORBIDDEN.some((pattern) => pattern.test(path))) violations.push(`${file}: ${path}`)
  }
}

// Development-only code, by its source file and by a string only it contains.
const DEV_ONLY_SOURCE = /^src\/(app\/core\/api\/rpc-debug\.ts$|testing\/)/
const DEV_ONLY_MARKER = 'vietstar:rpc-debug'
const debugCode: string[] = []
for (const [file, output] of outputs) {
  const sources = Object.keys(output.inputs ?? {}).map((input) => input.replaceAll('\\', '/'))
  if (sources.some((source) => DEV_ONLY_SOURCE.test(source)) || readFileSync(join(browser, file), 'utf8').includes(DEV_ONLY_MARKER)) {
    debugCode.push(file)
  }
}

console.log(`Initial JS (${initial.size} files): ${initialBytes} B gzip; budget ${INITIAL_JS_GZIP_BUDGET} B`)
console.log(`Public page JS (${publicFiles.size} files, all site routes): ${publicBytes} B gzip; budget ${PUBLIC_JS_GZIP_BUDGET} B`)
console.log(`Stylesheets: ${styleBytes} B gzip; budget ${STYLES_GZIP_BUDGET} B`)
let failed = false
for (const [name, bytes, budget] of [
  ['public page JS', publicBytes, PUBLIC_JS_GZIP_BUDGET],
  ['the stylesheets', styleBytes, STYLES_GZIP_BUDGET],
] as const) {
  if (bytes > budget) {
    console.error(`FAIL ${name} exceed the budget by ${bytes - budget} B`)
    failed = true
  }
}
if (initialBytes > INITIAL_JS_GZIP_BUDGET) {
  console.error(`FAIL initial JS exceeds the budget by ${initialBytes - INITIAL_JS_GZIP_BUDGET} B`)
  failed = true
}
if (violations.length > 0) {
  console.error('FAIL staff or NG-ZORRO code reaches the public website:')
  for (const violation of violations) console.error(`  ${violation}`)
  failed = true
}
if (debugCode.length > 0) {
  console.error(`FAIL development-only code (the call log, src/testing) is in the production build: ${debugCode.join(', ')}`)
  failed = true
}
if (!failed) console.log('Bundle check passed.')
process.exit(failed ? 1 : 0)

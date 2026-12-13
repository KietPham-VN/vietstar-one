// Bundle budget for the public website (run after `bun run build`: the
// production configuration writes dist/web-ng/browser-stats.json):
// - the initial JavaScript (main plus its static imports) must stay within
//   INITIAL_JS_GZIP_BUDGET bytes gzipped (level 9);
// - the JavaScript a public page loads (the initial chunks plus each site route
//   and their static imports) must not contain NG-ZORRO (its table, form and
//   dropdown included) nor any staff feature code.
// Never raise the budget to make a change pass: report and shrink instead.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const INITIAL_JS_GZIP_BUDGET = 212_000

interface Output {
  entryPoint?: string
  imports?: { path: string; kind: string }[]
  inputs?: Record<string, unknown>
}

const root = join(import.meta.dirname, '..')
const browser = join(root, 'dist', 'web-ng', 'browser')
const statsFile = join(root, 'dist', 'web-ng', 'browser-stats.json')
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

console.log(`Initial JS (${initial.size} files): ${initialBytes} B gzip; budget ${INITIAL_JS_GZIP_BUDGET} B`)
console.log(`Public page JS (${publicFiles.size} files, all site routes): ${publicBytes} B gzip`)
let failed = false
if (initialBytes > INITIAL_JS_GZIP_BUDGET) {
  console.error(`FAIL initial JS exceeds the budget by ${initialBytes - INITIAL_JS_GZIP_BUDGET} B`)
  failed = true
}
if (violations.length > 0) {
  console.error('FAIL staff or NG-ZORRO code reaches the public website:')
  for (const violation of violations) console.error(`  ${violation}`)
  failed = true
}
if (!failed) console.log('Bundle check passed.')
process.exit(failed ? 1 : 0)

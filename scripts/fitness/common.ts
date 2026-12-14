// Shared helpers for the architecture fitness checks (task check:architecture).
// Pure Bun: no dependencies, no network, no compilation of the workspace.

import { appendFileSync, existsSync, readFileSync } from 'node:fs'

export const ROOT = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')

export function trackedFiles(): string[] {
  const out = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: ROOT }).stdout.toString()
  return out.split('\0').filter((f) => f && existsSync(`${ROOT}${f}`))
}

export function read(path: string): string {
  return readFileSync(`${ROOT}${path}`, 'utf8')
}

/** Category of a tracked file; `null` means "not authored source, never measured". */
export type Category = 'csharp' | 'csharp-test' | 'typescript' | 'web-test' | 'powershell' | 'workflow' | 'terraform'

export function categorize(path: string): Category | null {
  if (path.includes('/gen/')) return null // generated protobuf clients
  // Applied migrations are immutable; EF Core migrations, their designer files and the model snapshot are generated.
  if (/\/migrations\//i.test(path) || path.endsWith('.sql')) return null
  if (path.startsWith('docs/')) return null
  if (path.endsWith('.cs')) return path.startsWith('tests/') ? 'csharp-test' : 'csharp'
  if (/\.(test|spec)\.ts$/.test(path) || /^apps\/[^/]+\/e2e\//.test(path) || path.includes('/src/testing/')) return 'web-test'
  if (path.endsWith('.ts')) return 'typescript'
  if (path.endsWith('.ps1') || path.endsWith('.psm1')) return 'powershell'
  if (path.startsWith('.github/workflows/')) return 'workflow'
  if (path.endsWith('.tf')) return 'terraform'
  return null
}

const LINE_COMMENT: Record<Category, RegExp> = {
  csharp: /^\s*\/\//,
  'csharp-test': /^\s*\/\//,
  typescript: /^\s*\/\//,
  'web-test': /^\s*\/\//,
  powershell: /^\s*#/,
  workflow: /^\s*#/,
  terraform: /^\s*(#|\/\/)/,
}

/** Code lines: not blank, not a whole-line comment (XML documentation included), not inside a block comment. */
export function codeLines(path: string, category: Category): number {
  const lines = read(path).split(/\r?\n/)
  const [open, close] = category === 'powershell' ? ['<#', '#>'] : ['/*', '*/']
  let inBlock = false
  let count = 0
  for (const raw of lines) {
    const line = raw.trim()
    if (inBlock) {
      if (line.includes(close)) inBlock = false
      continue
    }
    if (!line) continue
    if (line.startsWith(open)) {
      if (!line.includes(close, open.length)) inBlock = true
      continue
    }
    if (LINE_COMMENT[category].test(line)) continue
    count++
  }
  return count
}

export interface Baseline {
  version: number
  thresholds: Record<Category, number>
  growthAllowance: number
  files: Record<string, { lines: number; reason: string }>
}

export const BASELINE_PATH = 'scripts/fitness/baseline.json'

export function loadBaseline(): Baseline {
  return JSON.parse(read(BASELINE_PATH))
}

/** Prints to the console and, on GitHub Actions, to the job summary. */
export function report(title: string, lines: string[]): void {
  const text = [`### ${title}`, '', ...lines, ''].join('\n')
  console.log(text)
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) appendFileSync(summary, `${text}\n`)
}

export function fail(advisory: boolean, problems: string[]): never {
  if (problems.length && !advisory) process.exit(1)
  process.exit(0)
}

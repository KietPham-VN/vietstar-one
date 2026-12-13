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
export type Category =
  | 'rust'
  | 'rust-test'
  | 'react'
  | 'typescript'
  | 'web-test'
  | 'powershell'
  | 'workflow'
  | 'terraform'

export function categorize(path: string): Category | null {
  if (path.includes('/gen/')) return null // generated protobuf clients
  if (/\/migrations\//.test(path) || path.endsWith('.sql')) return null // applied migrations are immutable
  if (/apps\/web\/src\/i18n\/(vi|en)\.ts$/.test(path)) return null // localization dictionaries
  if (path.startsWith('docs/')) return null
  if (path.endsWith('.rs')) {
    if (/(^|\/)tests\//.test(path) || path.startsWith('crates/foundation-tests/') || path.includes('/examples/')) return 'rust-test'
    return 'rust'
  }
  if (/\.(test|spec)\.tsx?$/.test(path) || path.startsWith('apps/web/e2e/') || path.includes('/src/test/')) return 'web-test'
  if (path.endsWith('.tsx')) return 'react'
  if (path.endsWith('.ts')) return 'typescript'
  if (path.endsWith('.ps1') || path.endsWith('.psm1')) return 'powershell'
  if (path.startsWith('.github/workflows/')) return 'workflow'
  if (path.endsWith('.tf')) return 'terraform'
  return null
}

const LINE_COMMENT: Record<string, RegExp> = {
  rust: /^\s*\/\//,
  'rust-test': /^\s*\/\//,
  react: /^\s*\/\//,
  typescript: /^\s*\/\//,
  'web-test': /^\s*\/\//,
  powershell: /^\s*#/,
  workflow: /^\s*#/,
  terraform: /^\s*(#|\/\/)/,
}

/**
 * Code lines: not blank, not a whole-line comment, not inside a block comment.
 * For Rust source files the trailing `#[cfg(test)]` module is not counted:
 * unit tests next to the code must not push a module over its threshold.
 */
export function codeLines(path: string, category: Category): number {
  let lines = read(path).split(/\r?\n/)
  if (category === 'rust') {
    const tests = lines.findIndex((l) => /^#\[cfg\(test\)\]/.test(l))
    if (tests >= 0) lines = lines.slice(0, tests)
  }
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

export function workspaceCrates(): { name: string; dir: string; manifest: Record<string, any> }[] {
  const root = Bun.TOML.parse(read('Cargo.toml')) as any
  const dirs: string[] = []
  for (const member of root.workspace.members as string[]) {
    if (member.endsWith('/*')) {
      const base = member.slice(0, -2)
      for (const f of trackedFiles()) {
        const m = f.match(new RegExp(`^${base}/([^/]+)/Cargo\\.toml$`))
        if (m) dirs.push(`${base}/${m[1]}`)
      }
    } else dirs.push(member)
  }
  return [...new Set(dirs)].map((dir) => {
    const manifest = Bun.TOML.parse(read(`${dir}/Cargo.toml`).replace(/^﻿/, '')) as any
    return { name: manifest.package.name as string, dir, manifest }
  })
}

export function fail(advisory: boolean, problems: string[]): never {
  if (problems.length && !advisory) process.exit(1)
  process.exit(0)
}

// Change detection for CI (the `changes` job) and for a local preview.
//   bun scripts/ci/changes.ts                      this branch and its uncommitted changes against origin/main
//   bun scripts/ci/changes.ts --base <rev> --head <rev>
//   bun scripts/ci/changes.ts --github             in GitHub Actions (EVENT, REF, BASE, HEAD)
// Pull requests compare the whole pull request (merge base of base and head),
// not only the latest commit. Missing history or a failing git command means
// "unknown", and an unknown change set runs the full pipeline.

import { appendFileSync } from 'node:fs'
import { jobsToRun, parseNameStatus, plan, summary, type Change } from './plan'

const ZERO = /^0+$/

function git(...args: string[]): { ok: boolean; out: string } {
  const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' })
  return { ok: result.exitCode === 0, out: result.stdout.toString() }
}

function isCommit(rev: string): boolean {
  return rev !== '' && !ZERO.test(rev) && git('cat-file', '-e', `${rev}^{commit}`).ok
}

/**
 * Files changed between the merge base of `base` and `head` (or the working
 * tree when `head` is omitted), or `null` when unknown.
 */
export function changedFiles(base: string, head?: string): Change[] | null {
  if (!isCommit(base) || (head !== undefined && !isCommit(head))) return null
  const range = head === undefined ? ['--merge-base', base] : [`${base}...${head}`]
  const diff = git('diff', '--name-status', '-z', '-M', ...range)
  return diff.ok ? parseNameStatus(diff.out) : null
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

if (import.meta.main) {
  const github = process.argv.includes('--github')
  const event = github ? (process.env.EVENT ?? '') : 'pull_request'
  const ref = github ? (process.env.REF ?? '') : ''
  const base = (github ? process.env.BASE : argument('--base')) ?? 'origin/main'
  const head = github ? (process.env.HEAD ?? '') : argument('--head')
  // Full runs need no diff, except on main where costly jobs still follow it.
  const needsDiff = event === 'pull_request' || event === 'push'
  const result = plan({ event, ref, changes: needsDiff ? changedFiles(base, head) : [] })
  const report = summary(result)
  console.log(report)
  if (github) {
    const output = process.env.GITHUB_OUTPUT
    const step = process.env.GITHUB_STEP_SUMMARY
    if (!output) throw new Error('GITHUB_OUTPUT is not set')
    appendFileSync(output, `jobs=${JSON.stringify(jobsToRun(result))}\nmode=${result.mode}\n`)
    if (step) appendFileSync(step, report)
  }
}

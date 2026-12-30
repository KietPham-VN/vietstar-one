// Pure decision logic for change-aware CI: which jobs run, and why.
// No I/O here, so plan.test.ts covers every decision.

import { JOB_IDS, NOT_FORCED_ON_MAIN, ruleFor, type Category, type Job } from './rules'

/** One entry of `git diff --name-status`: renames and copies keep both paths. */
export interface Change {
  status: string
  path: string
  from?: string
}

export interface PlanInput {
  event: string
  ref: string
  /** `null` when the changed files could not be determined. */
  changes: Change[] | null
}

export interface JobDecision {
  run: boolean
  reasons: string[]
}

export interface Plan {
  mode: 'full' | 'selective'
  reason: string
  categories: Partial<Record<Category, string[]>>
  unknown: string[]
  jobs: Record<Job, JobDecision>
}

const FULL_EVENTS: Record<string, string> = {
  workflow_dispatch: 'manual run: the full pipeline was requested',
  schedule: 'scheduled full regression run',
}

/** Both sides of a rename or copy count: a file moved out of a component changes it too. Sorted in code-unit order. */
export function touchedPaths(changes: Change[]): string[] {
  return [...new Set(changes.flatMap((c) => (c.from ? [c.from, c.path] : [c.path])))].sort((a, b) => (a < b ? -1 : Number(a > b)))
}

/** Parses `git diff --name-status -z` output (`R100\0old\0new\0M\0path\0`). */
export function parseNameStatus(output: string): Change[] {
  const fields = output.split('\0').filter((f) => f !== '')
  const changes: Change[] = []
  for (let i = 0; i < fields.length; ) {
    const status = fields[i++]
    if (/^[RC]/.test(status)) {
      const from = fields[i++]
      changes.push({ status: status[0], from, path: fields[i++] })
    } else {
      changes.push({ status: status[0], path: fields[i++] })
    }
  }
  return changes
}

function emptyJobs(): Record<Job, JobDecision> {
  return Object.fromEntries(JOB_IDS.map((job) => [job, { run: false, reasons: [] }])) as Record<Job, JobDecision>
}

function classify(paths: string[]) {
  const categories: Partial<Record<Category, string[]>> = {}
  const unknown: string[] = []
  const jobs = emptyJobs()
  for (const path of paths) {
    const rule = ruleFor(path)
    if (!rule) {
      unknown.push(path)
      continue
    }
    ;(categories[rule.category] ??= []).push(path)
  }
  for (const [category, files] of Object.entries(categories) as [Category, string[]][]) {
    // Rules may share a category and still ask for different jobs.
    for (const job of new Set(files.flatMap((file) => ruleFor(file)!.jobs))) {
      jobs[job].run = true
      jobs[job].reasons.push(`${category} changed (${files.length} file${files.length === 1 ? '' : 's'})`)
    }
  }
  if (unknown.length) {
    for (const job of JOB_IDS) {
      jobs[job].run = true
      jobs[job].reasons.push(`${unknown.length} unclassified file${unknown.length === 1 ? '' : 's'}: running everything`)
    }
  }
  return { categories, unknown, jobs }
}

function force(jobs: Record<Job, JobDecision>, reason: string, except: readonly Job[] = []) {
  for (const job of JOB_IDS) {
    if (except.includes(job)) continue
    jobs[job].run = true
    jobs[job].reasons.unshift(reason)
  }
}

export function plan({ event, ref, changes }: PlanInput): Plan {
  const paths = changes ? touchedPaths(changes) : []
  const { categories, unknown, jobs } = classify(paths)

  if (FULL_EVENTS[event]) {
    force(jobs, FULL_EVENTS[event])
    return { mode: 'full', reason: FULL_EVENTS[event], categories, unknown, jobs }
  }
  if (changes === null) {
    const reason = 'the changed files could not be determined: running everything'
    force(jobs, reason)
    return { mode: 'full', reason, categories, unknown, jobs }
  }
  if (event === 'push' && ref === 'refs/heads/main') {
    // The release workflow publishes every commit on main whose CI push run
    // succeeded, so main always gets the full validation.
    const reason = 'push to main: the release workflow publishes this commit'
    force(jobs, reason, NOT_FORCED_ON_MAIN)
    return { mode: 'full', reason, categories, unknown, jobs }
  }
  if (unknown.length) {
    return { mode: 'full', reason: `unclassified changes: ${unknown.join(', ')}`, categories, unknown, jobs }
  }
  if (paths.length === 0) {
    return { mode: 'selective', reason: 'no files changed', categories, unknown, jobs }
  }
  const names = Object.keys(categories).join(', ')
  return { mode: 'selective', reason: `changed: ${names}`, categories, unknown, jobs }
}

export function jobsToRun(p: Plan): Job[] {
  return JOB_IDS.filter((job) => p.jobs[job].run)
}

/** A Markdown report for the job summary: what changed, what runs and why. */
export function summary(p: Plan): string {
  const lines = [`### Change detection: ${p.mode} run`, '', p.reason, '', '| Job | Runs | Why |', '|---|---|---|']
  for (const job of JOB_IDS) {
    const d = p.jobs[job]
    lines.push(`| \`${job}\` | ${d.run ? 'yes' : 'skipped'} | ${d.run ? d.reasons.join('; ') : 'no affecting change'} |`)
  }
  const categories = Object.entries(p.categories) as [Category, string[]][]
  if (categories.length || p.unknown.length) {
    lines.push('', '| Category | Files |', '|---|---|')
    for (const [category, files] of categories) lines.push(`| ${category} | ${list(files)} |`)
    if (p.unknown.length) lines.push(`| **unclassified** | ${list(p.unknown)} |`)
  }
  return `${lines.join('\n')}\n`
}

function list(files: string[]): string {
  const shown = files.slice(0, 10).map((f) => `\`${f}\``)
  return files.length > 10 ? `${shown.join(', ')} and ${files.length - 10} more` : shown.join(', ')
}

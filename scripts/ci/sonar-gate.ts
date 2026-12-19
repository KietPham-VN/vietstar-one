// The stricter gate of the sonar job on a pull request's new code (docs/infrastructure/code-quality.md, SonarQube Cloud).
//   SONAR_TOKEN=... PULL_REQUEST=<number> bun scripts/ci/sonar-gate.ts <project key>
// SonarQube Cloud's free plan offers only the built-in Sonar way quality gate
// (80 % coverage, 3 % duplication, every hotspot reviewed). After the analysis
// has passed it, this reads the pull request and requires at least 90 %
// coverage, no duplicated lines, no security hotspot to review and no open or
// confirmed issue. Without PULL_REQUEST (a push to main, a manual or scheduled
// run) it reads the branch in BRANCH and only reports: main's new code is the
// baseline pull requests are compared with, not a change to accept or refuse.

import { appendFileSync } from 'node:fs'

export const MIN_COVERAGE = 90

/** What SonarQube Cloud reports about the new code. */
export interface NewCode {
  /** Percent, `null` when the new code has no line to cover. */
  coverage: number | null
  linesToCover: number
  /** Percent of duplicated new lines, 0 when there are none. */
  duplication: number
  /** Open or confirmed issues. */
  issues: number
  /** Security hotspots still to review. */
  hotspots: number
}

export interface Verdict {
  ok: boolean
  failed: string[]
  text: string
}

export function evaluate(code: NewCode, scope: string, enforced: boolean): Verdict {
  const checks = [
    {
      name: 'Coverage',
      value: code.coverage === null ? 'no new line to cover' : `${code.coverage.toFixed(1)}% of ${code.linesToCover} lines`,
      required: `at least ${MIN_COVERAGE}%`,
      pass: code.coverage === null || code.coverage >= MIN_COVERAGE,
    },
    { name: 'Duplication', value: `${code.duplication.toFixed(1)}%`, required: '0.0%', pass: code.duplication === 0 },
    { name: 'Security hotspots to review', value: `${code.hotspots}`, required: '0', pass: code.hotspots === 0 },
    { name: 'Open issues', value: `${code.issues}`, required: '0', pass: code.issues === 0 },
  ]
  const failed = checks.filter((c) => !c.pass).map((c) => c.name)
  const outcome = failed.length === 0 ? 'passed' : enforced ? 'failed' : 'reported only (not a pull request)'
  const text = [
    `### New code gate (SonarQube Cloud, ${scope}): ${outcome}`,
    '',
    '| Check | New code | Required | |',
    '|---|---:|---:|---|',
    ...checks.map((c) => `| ${c.name} | ${c.value} | ${c.required} | ${c.pass ? 'passed' : 'failed'} |`),
    '',
  ].join('\n')
  return { ok: failed.length === 0 || !enforced, failed, text }
}

export interface Measure {
  metric: string
  value?: string
  periods?: { value?: string }[]
  period?: { value?: string }
}

/** New-code measures carry their value in `periods` (`period` in older answers, `value` for some metrics). */
export function measure(measures: Measure[], metric: string): number | null {
  const raw = measures.find((m) => m.metric === metric)
  const value = raw?.periods?.[0]?.value ?? raw?.period?.value ?? raw?.value
  return value === undefined ? null : Number(value)
}

if (import.meta.main) {
  const [project] = process.argv.slice(2)
  const token = process.env.SONAR_TOKEN
  const pullRequest = process.env.PULL_REQUEST
  const branch = process.env.BRANCH
  if (!project || !token || (!pullRequest && !branch) || (pullRequest && !/^\d+$/.test(pullRequest))) {
    console.error('usage: SONAR_TOKEN=... PULL_REQUEST=<number> | BRANCH=<name> bun scripts/ci/sonar-gate.ts <project key>')
    process.exit(2)
  }
  const target: Record<string, string> = pullRequest ? { pullRequest } : { branch: branch! }
  const get = async (path: string, params: Record<string, string>) => {
    const response = await fetch(`https://sonarcloud.io/api/${path}?${new URLSearchParams({ ...params, ...target })}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    if (!response.ok) throw new Error(`SonarQube Cloud answered ${response.status} to ${path}: ${await response.text()}`)
    return response.json()
  }
  const [measures, issues, hotspots] = await Promise.all([
    get('measures/component', { component: project, metricKeys: 'new_coverage,new_lines_to_cover,new_duplicated_lines_density' }),
    get('issues/search', { componentKeys: project, issueStatuses: 'OPEN,CONFIRMED', sinceLeakPeriod: 'true', ps: '1' }),
    get('hotspots/search', { projectKey: project, status: 'TO_REVIEW', sinceLeakPeriod: 'true', ps: '1' }),
  ])
  const list: Measure[] = measures.component.measures
  const linesToCover = measure(list, 'new_lines_to_cover') ?? 0
  const verdict = evaluate(
    {
      // A measured coverage always counts; only new code without one has nothing to cover.
      coverage: measure(list, 'new_coverage'),
      linesToCover,
      duplication: measure(list, 'new_duplicated_lines_density') ?? 0,
      // Counts from the API pass through Number before they reach the log (Sonar S5145).
      issues: Number(issues.paging?.total ?? issues.total),
      hotspots: Number(hotspots.paging.total),
    },
    // Only a number from the environment reaches the log (Sonar S5145, log injection).
    pullRequest ? `pull request ${Number(pullRequest)}` : 'this branch',
    !!pullRequest,
  )
  console.log(verdict.text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, verdict.text)
  process.exit(verdict.ok ? 0 : 1)
}

// The aggregate `CI status` check: the one check branch protection requires.
//   NEEDS='${{ toJSON(needs) }}' bun scripts/ci/status.ts
// A job the change detection planned must succeed; a job it did not plan must
// be skipped. Failed, cancelled or unexpectedly skipped jobs fail the check,
// and so does a failed change detection or a job missing from `needs`.

import { appendFileSync } from 'node:fs'
import { JOB_IDS } from './rules'

export interface Need {
  result: string
  outputs?: Record<string, string>
}

export interface Verdict {
  ok: boolean
  rows: { job: string; planned: boolean; result: string; verdict: string }[]
  problems: string[]
}

export function evaluate(needs: Record<string, Need>): Verdict {
  const problems: string[] = []
  const rows: Verdict['rows'] = []
  const detection = needs.changes
  if (detection?.result !== 'success') {
    problems.push(`change detection did not succeed (${detection?.result ?? 'missing'})`)
  }
  let planned: string[] = []
  try {
    planned = JSON.parse(detection?.outputs?.jobs ?? '')
    if (!Array.isArray(planned)) throw new Error('not a list')
  } catch {
    if (detection?.result === 'success') problems.push('change detection produced no job list')
  }

  for (const job of JOB_IDS) {
    const need = needs[job]
    const isPlanned = planned.includes(job)
    if (!need) {
      problems.push(`${job} is not listed in the status job's needs`)
      continue
    }
    let verdict: string
    if (need.result === 'success') verdict = isPlanned ? 'passed' : 'passed (not required)'
    else if (need.result === 'skipped' && !isPlanned) verdict = 'skipped: not affected'
    else if (need.result === 'skipped') verdict = 'unexpectedly skipped'
    else verdict = need.result
    if (!verdict.startsWith('passed') && verdict !== 'skipped: not affected') problems.push(`${job}: ${verdict}`)
    rows.push({ job, planned: isPlanned, result: need.result, verdict })
  }
  for (const job of Object.keys(needs)) {
    if (job !== 'changes' && !(JOB_IDS as readonly string[]).includes(job)) {
      problems.push(`${job} is not a known job in scripts/ci/rules.ts`)
    }
  }
  return { ok: problems.length === 0, rows, problems }
}

export function report(v: Verdict): string {
  const lines = [`### CI status: ${v.ok ? 'passed' : 'failed'}`, '', '| Job | Planned | Result |', '|---|---|---|']
  for (const r of v.rows) lines.push(`| \`${r.job}\` | ${r.planned ? 'yes' : 'no'} | ${r.verdict} |`)
  if (v.problems.length) lines.push('', ...v.problems.map((p) => `- ${p}`))
  return `${lines.join('\n')}\n`
}

if (import.meta.main) {
  const verdict = evaluate(JSON.parse(process.env.NEEDS ?? '{}'))
  const text = report(verdict)
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
  process.exit(verdict.ok ? 0 : 1)
}

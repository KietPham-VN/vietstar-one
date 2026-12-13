// F1 — file-size ratchet.
//   bun scripts/fitness/size.ts              check (fails on violations)
//   bun scripts/fitness/size.ts --advisory   report only
//   bun scripts/fitness/size.ts --refresh    lower recorded sizes to today's (never raises them)
// A file over its category threshold must be listed in baseline.json with a
// reason. A listed file may not grow more than `growthAllowance` (5 %). A listed
// file that has dropped under its threshold must be removed from the list.

import { writeFileSync } from 'node:fs'
import { BASELINE_PATH, categorize, codeLines, fail, loadBaseline, report, ROOT, trackedFiles } from './common'

const advisory = process.argv.includes('--advisory')
const refresh = process.argv.includes('--refresh')
const baseline = loadBaseline()
const problems: string[] = []
const listed: string[] = []
const measured = new Map<string, number>()

for (const path of trackedFiles()) {
  const category = categorize(path)
  if (!category) continue
  const lines = codeLines(path, category)
  measured.set(path, lines)
  const limit = baseline.thresholds[category]
  const entry = baseline.files[path]
  if (entry) {
    const allowed = Math.floor(entry.lines * (1 + baseline.growthAllowance))
    if (lines > allowed) problems.push(`${path}: ${lines} lines, recorded ${entry.lines} (+${baseline.growthAllowance * 100}% allowed). Split it or update its entry with a reason.`)
    else if (lines <= limit) problems.push(`${path}: now ${lines} lines, under the ${category} threshold ${limit}. Remove it from ${BASELINE_PATH}.`)
    listed.push(`| \`${path}\` | ${lines} | ${entry.lines} | ${limit} | ${entry.reason} |`)
  } else if (lines > limit) {
    problems.push(`${path}: ${lines} lines, over the ${category} threshold ${limit}. Split it along a real responsibility, or record it in ${BASELINE_PATH} with a reason.`)
  }
}

for (const path of Object.keys(baseline.files)) {
  if (!measured.has(path)) problems.push(`${path}: listed in ${BASELINE_PATH} but no longer exists. Remove the entry.`)
}

if (refresh) {
  for (const [path, entry] of Object.entries(baseline.files)) {
    const now = measured.get(path)
    if (now !== undefined && now < entry.lines) entry.lines = now
  }
  writeFileSync(`${ROOT}${BASELINE_PATH}`, `${JSON.stringify(baseline, null, 2)}\n`)
}

report('File size (F1)', [
  `${measured.size} authored files measured; ${listed.length} recorded exceptions; ${problems.length} problems.`,
  '',
  ...(listed.length ? ['| File | Lines | Recorded | Threshold | Reason |', '|---|---|---|---|---|', ...listed, ''] : []),
  ...problems.map((p) => `- ${p}`),
])
fail(advisory, problems)

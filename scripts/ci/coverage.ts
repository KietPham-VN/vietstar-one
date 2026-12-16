// Code coverage tables for the job summary (docs/infrastructure/ci-pipeline.md).
//   bun scripts/ci/coverage.ts dotnet artifacts/coverage/dotnet/report/Summary.json
//   bun scripts/ci/coverage.ts web apps/web/coverage/web/coverage-summary.json
// Reads the ReportGenerator JSON summary of the merged .NET reports or the
// Vitest (V8, Istanbul json-summary) summary of the web app, prints a Markdown
// table and appends it to $GITHUB_STEP_SUMMARY. It reports only: no threshold
// fails a build.

import { appendFileSync, readFileSync } from 'node:fs'

interface Count {
  covered: number
  total: number
}

/** `72.4% (2623/3623)`, or `n/a` when there is nothing to cover. */
export function cell({ covered, total }: Count): string {
  if (total === 0) return 'n/a'
  return `${((covered / total) * 100).toFixed(1)}% (${covered}/${total})`
}

interface DotnetCounts {
  coveredlines: number
  coverablelines: number
  coveredbranches: number
  totalbranches: number
  coveredmethods: number
  totalmethods: number
}

/** ReportGenerator `JsonSummary` (Summary.json). */
export interface DotnetSummary {
  summary: DotnetCounts
  coverage: { assemblies: (DotnetCounts & { name: string })[] }
}

export function dotnetReport(report: DotnetSummary): string {
  const row = (name: string, c: DotnetCounts) =>
    `| ${name} | ${cell({ covered: c.coveredlines, total: c.coverablelines })} | ${cell({ covered: c.coveredbranches, total: c.totalbranches })} | ${cell({ covered: c.coveredmethods, total: c.totalmethods })} |`
  const assemblies = [...report.coverage.assemblies].sort((a, b) => a.name.localeCompare(b.name))
  return [
    '### .NET code coverage',
    '',
    'Every test project merged; per-project Cobertura, the merged report and HTML are in the `coverage-dotnet` artifact.',
    '',
    '| Assembly | Lines | Branches | Methods |',
    '|---|---:|---:|---:|',
    ...assemblies.map((a) => row(a.name, a)),
    row('**Total**', report.summary),
    '',
  ].join('\n')
}

/** Istanbul `json-summary` (coverage-summary.json); only the total is used. */
export interface WebSummary {
  total: Record<'lines' | 'statements' | 'functions' | 'branches', Count>
}

export function webReport(report: WebSummary): string {
  const metrics = ['lines', 'branches', 'functions', 'statements'] as const
  return [
    '### Web code coverage (apps/web)',
    '',
    'Vitest V8 coverage of `apps/web/src`; the Cobertura and HTML reports are in the `coverage-web` artifact.',
    '',
    '| Metric | Coverage |',
    '|---|---:|',
    ...metrics.map((m) => `| ${m[0].toUpperCase()}${m.slice(1)} | ${cell(report.total[m])} |`),
    '',
  ].join('\n')
}

if (import.meta.main) {
  const [kind, file] = process.argv.slice(2)
  if ((kind !== 'dotnet' && kind !== 'web') || !file) {
    console.error('usage: bun scripts/ci/coverage.ts <dotnet|web> <summary.json>')
    process.exit(2)
  }
  const report = JSON.parse(readFileSync(file, 'utf8'))
  const text = kind === 'dotnet' ? dotnetReport(report) : webReport(report)
  console.log(text)
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
}

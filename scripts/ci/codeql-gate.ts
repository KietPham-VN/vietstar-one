// Fails the codeql CI job on high and critical findings (.github/workflows/codeql.yml).
// CodeQL itself only uploads its results; this reads the SARIF files it wrote and
// exits non-zero when a result's rule has a security severity of 7.0 or more,
// the threshold GitHub labels high. Lower findings stay in code scanning.
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

export const HIGH = 7

interface Rule {
  id: string
  properties?: { 'security-severity'?: string }
}
interface Result {
  ruleId?: string
  rule?: { index?: number; toolComponent?: { index?: number } }
  message?: { text?: string }
  locations?: { physicalLocation?: { artifactLocation?: { uri?: string }; region?: { startLine?: number } } }[]
}
interface Run {
  tool: { driver: { rules?: Rule[] }; extensions?: { rules?: Rule[] }[] }
  results?: Result[]
}
export interface Sarif {
  runs: Run[]
}

export interface Finding {
  rule: string
  severity: number
  where: string
  message: string
}

function severityOf(run: Run, ruleId: string): number {
  const rules = [...(run.tool.driver.rules ?? []), ...(run.tool.extensions ?? []).flatMap((e) => e.rules ?? [])]
  const value = rules.find((rule) => rule.id === ruleId)?.properties?.['security-severity']
  return value === undefined ? 0 : Number(value)
}

/** The results at or above the high threshold, in the order CodeQL reported them. */
export function blocking(sarif: Sarif): Finding[] {
  return sarif.runs.flatMap((run) =>
    (run.results ?? []).flatMap((result) => {
      const rule = result.ruleId ?? ''
      const severity = severityOf(run, rule)
      if (severity < HIGH) return []
      const location = result.locations?.[0]?.physicalLocation
      const where = `${location?.artifactLocation?.uri ?? '?'}:${location?.region?.startLine ?? '?'}`
      return [{ rule, severity, where, message: result.message?.text ?? '' }]
    }),
  )
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('usage: bun scripts/ci/codeql-gate.ts <sarif directory>')
  // The SARIF directory must be inside the runner's temporary directory or the checkout.
  const directory = resolve(process.argv[2])
  const roots = [process.env['RUNNER_TEMP'], process.cwd()].filter((root): root is string => !!root).map((root) => resolve(root) + sep)
  if (!roots.some((root) => (directory + sep).startsWith(root))) throw new Error(`${directory} is outside ${roots.join(' and ')}`)
  const files = readdirSync(directory).filter((name) => name.endsWith('.sarif'))
  if (files.length === 0) throw new Error(`no SARIF file in ${directory}`)
  const findings = files.flatMap((name) => blocking(JSON.parse(readFileSync(join(directory, name), 'utf8')) as Sarif))
  for (const f of findings) console.log(`::error file=${f.where.split(':')[0]}::${f.rule} (${f.severity}) at ${f.where}: ${f.message}`)
  console.log(`${findings.length} high or critical CodeQL finding(s) in ${files.join(', ')}`)
  if (findings.length > 0) process.exit(1)
}

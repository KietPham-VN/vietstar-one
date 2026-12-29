// Tests of the documentation contract (docs-contract.ts) with synthetic rules and documents: the
// documentation itself is in another repository, so what the check accepts and refuses is proven here.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { alertNames, alertsWithoutSection, citations, headingAnchors, listProblems, listedNames, unresolved, type Citation } from './docs-contract'

const RULES = ['groups:', '  - name: x', '    rules:', '      - alert: EndpointDown', '        expr: up == 0', '      - alert: DiskFull', '        expr: 1'].join('\n')

describe('alert sections', () => {
  test('reads the alert names of a rule file', () => {
    expect(alertNames(RULES)).toEqual(['EndpointDown', 'DiskFull'])
  })

  test('the alerts of this repository are found', () => {
    const rules = Bun.file(join(import.meta.dir, '../../infra/config/monitoring/prometheus/alerts.yml'))
    return rules.text().then((text) => expect(alertNames(text).length).toBeGreaterThan(20))
  })

  test('an alert needs a section of exactly its name', () => {
    const runbook = ['## Alerts', '### EndpointDown', 'text', '#### DiskFull', '### DiskFull soon', 'DiskFull'].join('\n')
    expect(alertsWithoutSection(['EndpointDown', 'DiskFull'], runbook)).toEqual(['DiskFull'])
    expect(alertsWithoutSection(['EndpointDown', 'DiskFull'], `${runbook}\n### DiskFull\n`)).toEqual([])
    expect(alertsWithoutSection(['EndpointDown'], '')).toEqual(['EndpointDown'])
  })
})

describe('list of documented alerts', () => {
  const real = (path: string) => Bun.file(join(import.meta.dir, '../../infra/config/monitoring/prometheus', path)).text()

  test('reads names and ignores comments and blank lines', () => {
    expect(listedNames('# why\nEndpointDown\n\n  DiskFull  # soon\n')).toEqual(['EndpointDown', 'DiskFull'])
  })

  test('an alert that is not listed, a listed name that is no alert and a repeated name are problems', () => {
    expect(listProblems(['EndpointDown', 'DiskFull'], ['EndpointDown', 'DiskFull'])).toEqual([])
    expect(listProblems(['EndpointDown', 'DiskFull'], ['EndpointDown'])).toHaveLength(1)
    expect(listProblems(['EndpointDown', 'DiskFull'], ['EndpointDown'])[0]).toContain('has the alert DiskFull, which')
    expect(listProblems(['EndpointDown'], ['EndpointDown', 'Gone'])[0]).toContain('lists Gone, which is not an alert')
    expect(listProblems(['EndpointDown'], ['EndpointDown', 'EndpointDown'])[0]).toContain('more than once')
  })

  test('every alert of this repository is listed as documented, and nothing else is', async () => {
    expect(listProblems(alertNames(await real('alerts.yml')), listedNames(await real('runbook-sections.txt')))).toEqual([])
  })
})

describe('citations', () => {
  const paths = (text: string) => citations(text).map((c) => (c.anchor ? `${c.path}#${c.anchor}` : c.path))

  test('finds paths, anchors and folders, without the punctuation around them', () => {
    expect(paths('# See docs/deployment/demo.md.')).toEqual(['docs/deployment/demo.md'])
    expect(paths('(docs/deployment/demo.md#container-runtime):')).toEqual(['docs/deployment/demo.md#container-runtime'])
    expect(paths('`docs/design/screen-patterns.md`, "Layout checks"')).toEqual(['docs/design/screen-patterns.md'])
    expect(paths('(docs/audits, finding F-02) and docs/plans/')).toEqual(['docs/audits', 'docs/plans'])
    expect(paths('strokeWidth 1.75, DESIGN.md); always')).toEqual(['DESIGN.md'])
  })

  test('ignores other things called docs', () => {
    expect(paths('https://docs.doppler.com/docs/install-cli')).toEqual([])
    expect(paths('https://github.com/x/y/blob/main/docs/configuration.md')).toEqual([])
    expect(paths('refresh docs/screenshots/ and docs/screenshots/login.png')).toEqual([])
    expect(paths("'docs/**', \"docs\", vietstar-docs/README.md")).toEqual([])
  })
})

describe('anchors', () => {
  test('are the anchors GitHub gives headings', () => {
    const markdown = ['# Title', '## Engine ownership', '### Tasks and container runtimes', '## `task` & [link](x.md)!', '## Engine ownership', '```', '## not a heading', '```', '<a id="explicit"></a>'].join('\n')
    expect([...headingAnchors(markdown)]).toEqual(['title', 'engine-ownership', 'tasks-and-container-runtimes', 'task--link', 'engine-ownership-1', 'explicit'])
  })
})

describe('resolution', () => {
  const documents: Record<string, string> = { 'docs/a.md': '# A\n## Uptime from outside\n', 'DESIGN.md': '# Design' }
  const exists = (path: string) => path in documents || path === 'docs'
  const read = (path: string) => documents[path] ?? null
  const cited = (...list: Citation[]) => new Map([['src/x.cs', list]])

  test('accepts what the documentation has', () => {
    expect(unresolved(cited({ path: 'docs/a.md' }, { path: 'docs/a.md', anchor: 'uptime-from-outside' }, { path: 'DESIGN.md' }, { path: 'docs' }), exists, read)).toEqual([])
  })

  test('reports a missing document and a missing heading once each', () => {
    const problems = unresolved(cited({ path: 'docs/b.md' }, { path: 'docs/b.md' }, { path: 'docs/a.md', anchor: 'gone' }), exists, read)
    expect(problems).toEqual(['src/x.cs cites docs/b.md, which the documentation does not have', 'src/x.cs cites docs/a.md#gone, but the document has no such heading'])
  })
})

describe('command line', () => {
  const script = join(import.meta.dir, 'docs-contract.ts')
  const run = (...args: string[]) => Bun.spawnSync(['bun', script, ...args], { stdout: 'pipe', stderr: 'pipe' })

  test('without a documentation checkout it fails instead of passing', () => {
    expect(run('--only', 'alerts').exitCode).toBe(2)
    expect(run('--only', 'references').exitCode).toBe(2)
    expect(run('--only', 'list').exitCode).toBe(0)
    const result = run()
    expect(result.exitCode).toBe(2)
    expect(result.stderr.toString()).toContain('Nothing was checked')
  })

  test('a directory that is not the documentation fails', () => {
    const empty = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    try {
      const result = run('--docs', empty, '--only', 'alerts')
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain('does not exist')
    } finally {
      rmSync(empty, { recursive: true })
    }
  })

  test('the code is read from the checkout --code names, and a directory without the rules fails', () => {
    const code = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    const docs = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    try {
      mkdirSync(join(docs, 'docs/infrastructure'), { recursive: true })
      writeFileSync(join(docs, 'docs/infrastructure/monitoring.md'), '### EndpointDown\n')
      mkdirSync(join(code, 'infra/config/monitoring/prometheus'), { recursive: true })
      writeFileSync(join(code, 'infra/config/monitoring/prometheus/runbook-sections.txt'), 'EndpointDown\nRetired\n')
      const empty = run('--docs', docs, '--code', code, '--only', 'alerts')
      expect(empty.exitCode).toBe(1)
      expect(empty.stdout.toString()).toContain('names no alert')
      writeFileSync(join(code, 'infra/config/monitoring/prometheus/alerts.yml'), RULES)
      const result = run('--docs', docs, '--code', code, '--only', 'alerts')
      expect(result.exitCode).toBe(1)
      const output = result.stdout.toString()
      expect(output).toContain("has no section '### DiskFull'")
      expect(output).toContain('has the alert DiskFull, which')
      expect(output).toContain("has no section '### Retired'")
      expect(output).toContain('lists Retired, which is not an alert')
      expect(output).not.toContain("'### EndpointDown'")
      const list = run('--code', code, '--only', 'list')
      expect(list.exitCode).toBe(1)
      expect(list.stdout.toString()).not.toContain('has no section')
    } finally {
      rmSync(code, { recursive: true })
      rmSync(docs, { recursive: true })
    }
  })

  test('a runbook that lacks one alert fails and names it; with every section it passes', async () => {
    const docs = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    try {
      const alerts = alertNames(await Bun.file(join(import.meta.dir, '../../infra/config/monitoring/prometheus/alerts.yml')).text())
      mkdirSync(join(docs, 'docs/infrastructure'), { recursive: true })
      const runbook = join(docs, 'docs/infrastructure/monitoring.md')
      writeFileSync(runbook, alerts.map((alert) => `### ${alert}\n`).join('\n'))
      expect(run('--docs', docs, '--only', 'alerts').exitCode).toBe(0)
      writeFileSync(runbook, alerts.slice(1).map((alert) => `### ${alert}\n`).join('\n'))
      const result = run('--docs', docs, '--only', 'alerts')
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`has no section '### ${alerts[0]}'`)
    } finally {
      rmSync(docs, { recursive: true })
    }
  })
})

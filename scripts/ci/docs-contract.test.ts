// Tests of the documentation contract (docs-contract.ts) with synthetic rules and documents: the
// documentation itself is in another repository, so what the check accepts and refuses is proven here.
import { describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { alertNames, alertsWithoutSection, citations, headingAnchors, identifierMap, listProblems, listedNames, unresolved, type Citation } from './docs-contract'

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
  const paths = (text: string) => citations(text).map((c) => (c.id ? `name ${c.id}` : c.path) + (c.anchor ? `#${c.anchor}` : ''))

  test('finds names, with the anchor, without the punctuation around them', () => {
    expect(paths('# See vietstar-docs:demo-runbook.')).toEqual(['name demo-runbook'])
    expect(paths('(vietstar-docs:demo-runbook#container-runtime):')).toEqual(['name demo-runbook#container-runtime'])
    expect(paths('`vietstar-docs:adr-0007`, "Decision"')).toEqual(['name adr-0007'])
    expect(paths('the private repository (vietstar-docs, team members); vietstar-docs: its CI; VietstarCoffee/vietstar-docs')).toEqual([])
    expect(paths('github.com/VietstarCoffee/vietstar-docs:x and my-vietstar-docs:x')).toEqual([])
  })

  test('finds paths, anchors and folders, without the punctuation around them', () => {
    expect(paths('# See docs/runbooks/demo.md.')).toEqual(['docs/runbooks/demo.md'])
    expect(paths('(docs/runbooks/demo.md#container-runtime):')).toEqual(['docs/runbooks/demo.md#container-runtime'])
    expect(paths('`docs/design/patterns.md`, "Layout checks"')).toEqual(['docs/design/patterns.md'])
    expect(paths('(docs/reports, finding F-02) and docs/notes/')).toEqual(['docs/reports', 'docs/notes'])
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
  const map = new Map([['runbook', 'docs/a.md'], ['stale', 'docs/b.md'], ['finance', 'docs/held.md']])
  const held = new Set(['docs/held.md'])

  test('accepts what the documentation has', () => {
    const result = unresolved(cited({ path: 'docs/a.md' }, { path: 'docs/a.md', anchor: 'uptime-from-outside' }, { path: 'DESIGN.md' }, { path: 'docs' }), { exists, read })
    expect(result).toEqual({ problems: [], held: [] })
  })

  test('reports a missing document and a missing heading once each', () => {
    const { problems } = unresolved(cited({ path: 'docs/b.md' }, { path: 'docs/b.md' }, { path: 'docs/a.md', anchor: 'gone' }), { exists, read })
    expect(problems).toEqual(['src/x.cs cites docs/b.md, which the documentation does not have', 'src/x.cs cites docs/a.md#gone, but the document has no such heading'])
  })

  test('a name resolves through the map to a document and a heading', () => {
    expect(unresolved(cited({ id: 'runbook' }, { id: 'runbook', anchor: 'Uptime-from-outside' }), { exists, read, map, held })).toEqual({ problems: [], held: [] })
  })

  test('a name the map lacks, a mapped document that is missing and a missing heading are problems', () => {
    const { problems } = unresolved(cited({ id: 'unknown' }, { id: 'stale' }, { id: 'runbook', anchor: 'gone' }), { exists, read, map, held })
    expect(problems).toEqual([
      'src/x.cs cites vietstar-docs:unknown, a name that scripts/checks/public-identifiers.tsv does not map to a document',
      'src/x.cs cites vietstar-docs:stale (docs/b.md), which the documentation does not have',
      'src/x.cs cites vietstar-docs:runbook#gone, but docs/a.md has no such heading',
    ])
    expect(unresolved(cited({ id: 'runbook' }), { exists, read }).problems).toHaveLength(1)
  })

  test('a citation of a held document is reported as held and not verified, not as a problem', () => {
    const result = unresolved(cited({ id: 'finance', anchor: 'anything' }, { path: 'docs/held.md' }), { exists, read, map, held })
    expect(result.problems).toEqual([])
    expect(result.held).toHaveLength(2)
    expect(result.held[0]).toContain('vietstar-docs:finance (docs/held.md), which is held for review')
    expect(result.held[0]).toContain('NOT VERIFIED')
  })
})

describe('map of names', () => {
  test('reads a name and a path a line, with comments', () => {
    const { map, problems } = identifierMap('# name, tab, path\nrunbook\tdocs/a.md\n\nadr-0007\tdocs/adr/0007.md # stack\n')
    expect([...map]).toEqual([['runbook', 'docs/a.md'], ['adr-0007', 'docs/adr/0007.md']])
    expect(problems).toEqual([])
  })

  test('a malformed line and a name mapped twice are problems', () => {
    const { map, problems } = identifierMap('runbook docs/a.md\nUpper\tdocs/a.md\nrunbook\tdocs/a.md\nrunbook\tdocs/b.md\n')
    expect(map.size).toBe(1)
    expect(problems).toHaveLength(3)
    expect(problems[2]).toContain('more than once')
  })
})

describe('command line', () => {
  const script = join(import.meta.dir, 'docs-contract.ts')
  const run = (...args: string[]) => Bun.spawnSync(['bun', script, ...args], { stdout: 'pipe', stderr: 'pipe' })
  /** A documentation checkout with the map and a runbook; the path of the runbook. */
  const documentation = (docs: string, runbook: string, path = 'docs/runbooks/monitoring.md') => {
    mkdirSync(dirname(join(docs, path)), { recursive: true })
    mkdirSync(join(docs, 'scripts/checks'), { recursive: true })
    writeFileSync(join(docs, 'scripts/checks/public-identifiers.tsv'), `monitoring\t${path}\n`)
    writeFileSync(join(docs, path), runbook)
    return join(docs, path)
  }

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
      documentation(docs, '### EndpointDown\n')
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
      // The file the alert messages of this repository link to.
      const messages = await Bun.file(join(import.meta.dir, '../../infra/config/monitoring/alertmanager/messages.tmpl')).text()
      const linked = /vietstar-docs\/blob\/main\/([^#\s]+)#/.exec(messages)?.[1] ?? ''
      expect(linked).toEndWith('.md')
      const runbook = documentation(docs, alerts.map((alert) => `### ${alert}\n`).join('\n'), linked)
      expect(run('--docs', docs, '--only', 'alerts').exitCode).toBe(0)
      writeFileSync(runbook, alerts.slice(1).map((alert) => `### ${alert}\n`).join('\n'))
      const result = run('--docs', docs, '--only', 'alerts')
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain(`has no section '### ${alerts[0]}'`)
      // The runbook under another path than the alert messages link to.
      mkdirSync(join(docs, 'docs/elsewhere'))
      writeFileSync(join(docs, 'docs/elsewhere/runbook.md'), alerts.map((alert) => `### ${alert}\n`).join('\n'))
      writeFileSync(join(docs, 'scripts/checks/public-identifiers.tsv'), 'monitoring\tdocs/elsewhere/runbook.md\n')
      const moved = run('--docs', docs, '--only', 'alerts')
      expect(moved.exitCode).toBe(1)
      expect(moved.stdout.toString()).toContain(`messages.tmpl links to ${linked}, but`)
    } finally {
      rmSync(docs, { recursive: true })
    }
  })

  test('a held runbook is said to be held and not verified; a held file that is present fails', () => {
    const docs = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    try {
      const runbook = documentation(docs, '')
      writeFileSync(join(docs, 'scripts/checks/held-for-review.txt'), '# waiting for the owner\ndocs/runbooks/monitoring.md\n')
      const present = run('--docs', docs, '--only', 'alerts')
      expect(present.exitCode).toBe(1)
      expect(present.stdout.toString()).toContain('is held for review (scripts/checks/held-for-review.txt) but is in the documentation')
      rmSync(runbook)
      const result = run('--docs', docs, '--only', 'alerts')
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain('HELD FOR REVIEW, not a pass and not a failure (1)')
      expect(result.stdout.toString()).toContain('the alert sections are NOT VERIFIED')
    } finally {
      rmSync(docs, { recursive: true })
    }
  })

  test('a name that the map sends to a missing file fails, whoever cites it', () => {
    const docs = mkdtempSync(join(tmpdir(), 'vietstar-docs-contract-'))
    try {
      documentation(docs, '')
      writeFileSync(join(docs, 'scripts/checks/public-identifiers.tsv'), 'monitoring\tdocs/runbooks/monitoring.md\nstale\tdocs/gone.md\n')
      const result = run('--docs', docs, '--only', 'list')
      expect(result.exitCode).toBe(1)
      expect(result.stdout.toString()).toContain('maps stale to docs/gone.md, which the documentation does not have')
    } finally {
      rmSync(docs, { recursive: true })
    }
  })
})

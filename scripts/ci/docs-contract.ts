// What this repository requires of the private documentation (vietstar-docs),
// which keeps the layout it had here (docs/..., DESIGN.md at the root):
//   list        every alert of infra/config/monitoring/prometheus/alerts.yml is named in runbook-sections.txt
//               beside it, and nothing else is: the part this repository checks by itself, without --docs;
//   alerts      the list, and every alert and every listed name has its section "### <alert>" in
//               docs/infrastructure/monitoring.md, whose anchor the alert messages link to;
//   references  every documentation path that a tracked file of this repository cites exists there,
//               and so does the heading of a cited anchor (a path followed by #heading).
//   bun scripts/ci/docs-contract.ts --docs <checkout of vietstar-docs> [--code <checkout of this repository>] [--only alerts|references]
//   bun scripts/ci/docs-contract.ts --only list
// --code names the checkout whose rules and citations are read; without it, the one this script is in.
// The documentation repository keeps its own reviewed copy of this script and of docs.ts and gives --code a
// checkout of this repository, which it only reads: it runs nothing from it and needs no credential for it.
// task test:monitoring runs the alerts part when VIETSTAR_DOCS_ROOT names a checkout.
// Nothing here may make this repository's build, tests or CI need the documentation: without --docs
// only the list is checked, and asking for anything else fails instead of reporting success.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { option, trackedFiles } from './docs'

const RUNBOOK = 'docs/infrastructure/monitoring.md'
const RULES = 'infra/config/monitoring/prometheus/alerts.yml'
const LISTED = 'infra/config/monitoring/prometheus/runbook-sections.txt'

/** The alert names of a Prometheus rule file. */
export function alertNames(rules: string): string[] {
  return [...rules.matchAll(/^[ \t]*- alert:[ \t]*(\S+)[ \t]*$/gm)].map((m) => m[1])
}

/** Alerts without a section of exactly their name in the runbook. */
export function alertsWithoutSection(alerts: string[], runbook: string): string[] {
  const sections = new Set([...runbook.matchAll(/^### (.+?)[ \t]*$/gm)].map((m) => m[1]))
  return alerts.filter((alert) => !sections.has(alert))
}

/** The names of a list file: one a line, `#` starts a comment. */
export function listedNames(text: string): string[] {
  return text.split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean)
}

/** Alerts that are not listed as documented, and listed names that are no alert or are listed twice. */
export function listProblems(alerts: string[], listed: string[]): string[] {
  const known = new Set(alerts)
  const named = new Set(listed)
  return [
    ...alerts.filter((alert) => !named.has(alert)).map((alert) => `${RULES} has the alert ${alert}, which ${LISTED} does not list: write its runbook section and list it.`),
    ...[...named].filter((name) => !known.has(name)).map((name) => `${LISTED} lists ${name}, which is not an alert of ${RULES}.`),
    ...[...named].filter((name) => listed.indexOf(name) !== listed.lastIndexOf(name)).map((name) => `${LISTED} lists ${name} more than once.`),
  ]
}

export interface Citation {
  path: string
  anchor?: string
}

// A path that begins a token: `https://example.com/docs/x` and `vietstar-docs/docs` name something else.
const CITATION = /(?<![\w./\\-])(docs\/[\w./-]*[\w/-]|DESIGN\.md)(?:#([\w-]+))?/g
// The Keycloak theme's own folder of screenshots (apps/keycloak-theme/docs/screenshots), named from inside the theme.
const NOT_DOCUMENTATION = /^docs\/screenshots(\/|$)/

/** The documentation paths a text cites, with the anchor when one follows. */
export function citations(text: string): Citation[] {
  return [...text.matchAll(CITATION)]
    .map((m) => ({ path: m[1].replace(/\/$/, ''), anchor: m[2] }))
    .filter((c) => !NOT_DOCUMENTATION.test(c.path))
}

/** The anchors GitHub gives the headings of a Markdown file, and its explicit ones. */
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>()
  const seen = new Map<string, number>()
  const prose = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
  for (const [, title] of prose.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm)) {
    const text = title.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[`*]/g, '')
    const slug = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
    const count = seen.get(slug) ?? 0
    seen.set(slug, count + 1)
    anchors.add(count ? `${slug}-${count}` : slug)
  }
  for (const [, id] of prose.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(id)
  return anchors
}

/** Cited paths that do not exist, and cited anchors without a heading; `read` returns null for a missing path or a directory. */
export function unresolved(cited: Map<string, Citation[]>, exists: (path: string) => boolean, read: (path: string) => string | null): string[] {
  const problems: string[] = []
  const anchors = new Map<string, Set<string>>()
  for (const [file, list] of cited) {
    for (const { path, anchor } of list) {
      if (!exists(path)) {
        problems.push(`${file} cites ${path}, which the documentation does not have`)
      } else if (anchor && path.endsWith('.md')) {
        if (!anchors.has(path)) anchors.set(path, headingAnchors(read(path) ?? ''))
        if (!anchors.get(path)?.has(anchor.toLowerCase())) problems.push(`${file} cites ${path}#${anchor}, but the document has no such heading`)
      }
    }
  }
  return [...new Set(problems)]
}

// Fixtures of the change detection and of this check name documentation paths that are not citations.
const NOT_SCANNED = /^scripts\/ci\/[^/]+\.test\.ts$|(^|\/)(bun\.lock|packages\.lock\.json)$/

/** What the tracked text files of a checkout cite. */
export function citedBy(root: string): Map<string, Citation[]> {
  const cited = new Map<string, Citation[]>()
  for (const file of trackedFiles(root)) {
    const path = join(root, file)
    if (NOT_SCANNED.test(file) || !existsSync(path) || !statSync(path).isFile()) continue
    const text = readFileSync(path, 'utf8')
    if (text.includes('\0')) continue // a picture or another binary file
    const list = citations(text)
    if (list.length) cited.set(file, list)
  }
  return cited
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  let code = resolve(import.meta.dir, '../..')
  let docs: string | undefined
  let only: string | undefined
  try {
    docs = option(args, '--docs')
    only = option(args, '--only')
    code = option(args, '--code') ?? code
  } catch (error) {
    console.error((error as Error).message)
  }
  if ((!docs && only !== 'list') || (only && only !== 'alerts' && only !== 'references' && only !== 'list')) {
    console.error('usage: bun scripts/ci/docs-contract.ts --docs <checkout of vietstar-docs> [--code <checkout of the code>] [--only alerts|references]')
    console.error('       bun scripts/ci/docs-contract.ts --only list')
    console.error('Nothing was checked. This repository does not hold the documentation; give the path of a checkout.')
    process.exit(2)
  }
  const inDocs = (path: string) => join(docs ?? '', path)
  const problems: string[] = []
  if (only !== 'references') {
    const alerts = existsSync(join(code, RULES)) ? alertNames(readFileSync(join(code, RULES), 'utf8')) : []
    if (!alerts.length) problems.push(`${join(code, RULES)} names no alert: the rule file or this check changed, or --code is not a checkout of the code`)
    const listed = existsSync(join(code, LISTED)) ? listedNames(readFileSync(join(code, LISTED), 'utf8')) : []
    if (!existsSync(join(code, LISTED))) problems.push(`${join(code, LISTED)} does not exist.`)
    const unlisted = listProblems(alerts, listed)
    problems.push(...unlisted)
    console.log(`${alerts.length} alerts, ${listed.length} listed as documented; ${unlisted.length} differences.`)
    if (only === 'list') {
      // Nothing else: the documentation is not read.
    } else if (existsSync(inDocs(RUNBOOK))) {
      const missing = alertsWithoutSection([...new Set([...alerts, ...listed])], readFileSync(inDocs(RUNBOOK), 'utf8'))
      problems.push(...missing.map((alert) => `${RUNBOOK} has no section '### ${alert}'.`))
      console.log(`${new Set([...alerts, ...listed]).size} alerts and listed names; ${missing.length} without a runbook section.`)
    } else {
      problems.push(`${inDocs(RUNBOOK)} does not exist: is ${docs} a checkout of the documentation?`)
    }
  }
  if (only !== 'alerts' && only !== 'list') {
    const cited = citedBy(code)
    const isFile = (path: string) => existsSync(inDocs(path)) && statSync(inDocs(path)).isFile()
    const broken = unresolved(cited, (path) => existsSync(inDocs(path)), (path) => (isFile(path) ? readFileSync(inDocs(path), 'utf8') : null))
    const count = [...cited.values()].reduce((sum, list) => sum + list.length, 0)
    console.log(`${count} citations of documentation in ${cited.size} files of this repository; ${broken.length} unresolved.`)
    problems.push(...broken)
  }
  for (const problem of problems) console.log(`- ${problem}`)
  process.exit(problems.length ? 1 : 0)
}

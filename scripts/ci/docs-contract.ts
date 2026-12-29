// What this repository requires of the private documentation (vietstar-docs):
//   list        every alert of infra/config/monitoring/prometheus/alerts.yml is named in runbook-sections.txt
//               beside it, and nothing else is: the part this repository checks by itself, without --docs;
//   alerts      the list, and every alert and every listed name has its section "### <alert>" in the
//               monitoring runbook, whose anchor the alert messages name;
//   references  every document that a tracked file of this repository cites exists there, and so does
//               the heading of a cited anchor (a citation followed by #heading).
// This repository cites a document by a name, vietstar-docs:<name>, optionally with #heading. The
// documentation repository maps each name to a file in scripts/checks/public-identifiers.tsv (name, tab, path),
// and may list files it holds back in scripts/checks/held-for-review.txt: a citation of one of those is reported
// as held, not as missing. A path under the old documentation folder and the design contract's file name
// are citations too, resolved as they are written.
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

const RUNBOOK = 'monitoring' // the name of the monitoring runbook in the map
const MAP = 'scripts/checks/public-identifiers.tsv'
const HELD = 'scripts/checks/held-for-review.txt'
const RULES = 'infra/config/monitoring/prometheus/alerts.yml'
const LISTED = 'infra/config/monitoring/prometheus/runbook-sections.txt'

/** The alert names of a Prometheus rule file. */
export function alertNames(rules: string): string[] {
  return [...rules.matchAll(/^[ \t]*- alert:[ \t]*(\S+)[ \t]*$/gm)].map((m) => m[1])
}

/** Alerts without a section of exactly their name in the runbook. */
export function alertsWithoutSection(alerts: string[], runbook: string): string[] {
  const sections = new Set([...runbook.matchAll(/^### (.+)$/gm)].map((m) => m[1].trimEnd()))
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

/** A cited document: by its name in the map (`id`), or by its path. */
export interface Citation {
  id?: string
  path?: string
  anchor?: string
}

/** The map of names to paths (name, tab, path a line; `#` starts a comment), and what is wrong with it. */
export function identifierMap(text: string): { map: Map<string, string>; problems: string[] } {
  const map = new Map<string, string>()
  const problems: string[] = []
  for (const line of listedNames(text)) {
    const [id, path, ...rest] = line.split('\t')
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !path || rest.length) problems.push(`${MAP}: '${line}' is not a name, a tab and a path.`)
    else if (map.has(id)) problems.push(`${MAP} maps ${id} more than once.`)
    else map.set(id, path)
  }
  return { map, problems }
}

// A path that begins a token: `https://example.com/docs/x` and `vietstar-docs/docs` name something else.
const CITATION = /(?<![\w./\\-])(?:vietstar-docs:([a-z0-9][a-z0-9-]*)|(docs\/[\w./-]*[\w/-]|DESIGN\.md))(?:#([\w-]+))?/g
// The Keycloak theme's own folder of screenshots (apps/keycloak-theme/docs/screenshots), named from inside the theme.
const NOT_DOCUMENTATION = /^docs\/screenshots(\/|$)/

/** The documents a text cites, by name or by path, with the anchor when one follows. */
export function citations(text: string): Citation[] {
  return [...text.matchAll(CITATION)]
    .map((m): Citation => (m[1] ? { id: m[1], anchor: m[3] } : { path: m[2].replace(/\/$/, ''), anchor: m[3] }))
    .filter((c) => !c.path || !NOT_DOCUMENTATION.test(c.path))
}

/** A heading without its link targets: [text](target) and ![alt](target) become their text. */
function withoutLinkTargets(title: string): string {
  let out = ''
  let at = 0
  while (at < title.length) {
    const open = title.indexOf('[', at)
    const close = open < 0 ? -1 : title.indexOf(']', open)
    if (close < 0) break
    if (title[close + 1] !== '(') {
      out += title.slice(at, close + 1)
      at = close + 1
      continue
    }
    const end = title.indexOf(')', close)
    if (end < 0) break
    const image = open > at && title[open - 1] === '!' ? 1 : 0
    out += title.slice(at, open - image) + title.slice(open + 1, close)
    at = end + 1
  }
  return out + title.slice(at)
}

/** The anchors GitHub gives the headings of a Markdown file, and its explicit ones. */
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>()
  const seen = new Map<string, number>()
  const prose = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '')
  for (const [, raw] of prose.matchAll(/^#{1,6}[ \t](.+)$/gm)) {
    let end = raw.trimEnd().length
    while (end > 0 && raw[end - 1] === '#') end--
    const title = raw.slice(0, end).trim()
    const text = withoutLinkTargets(title).replace(/[`*]/g, '')
    const slug = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '').replace(/\s/g, '-')
    const count = seen.get(slug) ?? 0
    seen.set(slug, count + 1)
    anchors.add(count ? `${slug}-${count}` : slug)
  }
  for (const [, id] of prose.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(id)
  return anchors
}

export interface Documentation {
  exists: (path: string) => boolean
  /** The text of a file; null for a missing path or a directory. */
  read: (path: string) => string | null
  map?: Map<string, string>
  held?: Set<string>
}

/**
 * Citations that do not resolve (a name the map lacks, a document that does not exist, an anchor without a
 * heading), and separately the citations of a document that is held back: those are not verified.
 */
export function unresolved(cited: Map<string, Citation[]>, docs: Documentation): { problems: string[]; held: string[] } {
  const problems: string[] = []
  const held: string[] = []
  const anchors = new Map<string, Set<string>>()
  for (const [file, list] of cited) {
    for (const { id, path: written, anchor } of list) {
      const path = id ? docs.map?.get(id) : written
      const name = id ? `vietstar-docs:${id}` : written
      if (!path) {
        problems.push(`${file} cites ${name}, a name that ${MAP} does not map to a document`)
      } else if (docs.held?.has(path)) {
        held.push(`${file} cites ${name}${id ? ` (${path})` : ''}, which is held for review (${HELD}) and not published: NOT VERIFIED`)
      } else if (!docs.exists(path)) {
        problems.push(`${file} cites ${name}${id ? ` (${path})` : ''}, which the documentation does not have`)
      } else if (anchor && path.endsWith('.md')) {
        if (!anchors.has(path)) anchors.set(path, headingAnchors(docs.read(path) ?? ''))
        if (!anchors.get(path)?.has(anchor.toLowerCase())) problems.push(`${file} cites ${name}#${anchor}, but ${id ? path : 'the document'} has no such heading`)
      }
    }
  }
  return { problems: [...new Set(problems)], held: [...new Set(held)] }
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
  const isFile = (path: string) => existsSync(inDocs(path)) && statSync(inDocs(path)).isFile()
  const problems: string[] = []
  const notVerified: string[] = []
  let map = new Map<string, string>()
  let held = new Set<string>()
  if (docs) {
    if (isFile(MAP)) {
      const read = identifierMap(readFileSync(inDocs(MAP), 'utf8'))
      map = read.map
      problems.push(...read.problems)
    } else {
      problems.push(`${inDocs(MAP)} does not exist: is ${docs} a checkout of the documentation?`)
    }
    if (isFile(HELD)) held = new Set(listedNames(readFileSync(inDocs(HELD), 'utf8')))
    for (const [id, path] of map) {
      if (held.has(path) && existsSync(inDocs(path))) problems.push(`${path} is held for review (${HELD}) but is in the documentation.`)
      else if (!held.has(path) && !existsSync(inDocs(path))) problems.push(`${MAP} maps ${id} to ${path}, which the documentation does not have.`)
    }
  }
  if (only !== 'references') {
    const alerts = existsSync(join(code, RULES)) ? alertNames(readFileSync(join(code, RULES), 'utf8')) : []
    if (!alerts.length) problems.push(`${join(code, RULES)} names no alert: the rule file or this check changed, or --code is not a checkout of the code`)
    const listed = existsSync(join(code, LISTED)) ? listedNames(readFileSync(join(code, LISTED), 'utf8')) : []
    if (!existsSync(join(code, LISTED))) problems.push(`${join(code, LISTED)} does not exist.`)
    const unlisted = listProblems(alerts, listed)
    problems.push(...unlisted)
    console.log(`${alerts.length} alerts, ${listed.length} listed as documented; ${unlisted.length} differences.`)
    const runbook = map.get(RUNBOOK)
    if (only === 'list') {
      // Nothing else: the documentation is not read.
    } else if (!runbook) {
      problems.push(`${MAP} does not map ${RUNBOOK}, the runbook with the alert sections.`)
    } else if (held.has(runbook)) {
      notVerified.push(`${runbook}, the runbook, is held for review (${HELD}) and not published: the alert sections are NOT VERIFIED`)
    } else if (isFile(runbook)) {
      const missing = alertsWithoutSection([...new Set([...alerts, ...listed])], readFileSync(inDocs(runbook), 'utf8'))
      problems.push(...missing.map((alert) => `${runbook} has no section '### ${alert}'.`))
      console.log(`${new Set([...alerts, ...listed]).size} alerts and listed names; ${missing.length} without a runbook section.`)
      // An alert message names its section as vietstar-docs:monitoring#<alert in lower case>, which is the
      // anchor of the heading "### <alert>": the section check above is what keeps that pointer true.
    } else {
      problems.push(`${inDocs(runbook)} does not exist: is ${docs} a checkout of the documentation?`)
    }
  }
  if (only !== 'alerts' && only !== 'list') {
    const cited = citedBy(code)
    const result = unresolved(cited, { exists: (path) => existsSync(inDocs(path)), read: (path) => (isFile(path) ? readFileSync(inDocs(path), 'utf8') : null), map, held })
    const count = [...cited.values()].reduce((sum, list) => sum + list.length, 0)
    console.log(`${count} citations of documentation in ${cited.size} files of this repository; ${result.problems.length} unresolved, ${result.held.length} of held documents.`)
    problems.push(...result.problems)
    notVerified.push(...result.held)
  }
  if (notVerified.length) console.log(`HELD FOR REVIEW, not a pass and not a failure (${notVerified.length}):`)
  for (const line of notVerified) console.log(`- ${line}`)
  for (const problem of problems) console.log(`- ${problem}`)
  process.exit(problems.length ? 1 : 0)
}

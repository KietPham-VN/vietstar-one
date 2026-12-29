// Documentation check (the `docs` job): every relative link in a tracked
// Markdown file must point at a tracked file or directory, and this repository
// tracks no documentation: docs/ and DESIGN.md are in the private repository
// vietstar-docs (AGENTS.md, Private documentation).
//   bun scripts/ci/docs.ts
//   bun scripts/ci/docs.ts --root <checkout> [--also <checkout>]
// --root checks another checkout instead of the current directory. --also names
// a second checkout whose tracked files a link may point at as well: the private
// documentation keeps the layout it had in this repository, so its links to
// source files resolve in a checkout of this repository (docs-contract.ts). A
// checkout that lists files it holds back in scripts/checks/held-for-review.txt (one
// path a line) has links to them reported as held, not as broken.

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'

// No two adjacent quantifiers match the same characters, so a long run of spaces cannot backtrack.
const INLINE = /!?\[[^\][]*\]\([ \t]*<?([^)\s>]+)>?[ \t]*(?:"[^"]*"[ \t]*)?\)/g
const REFERENCE = /^[ \t]*\[[^\]]+\]:[ \t]*<?([^\s>]+)>?[ \t]*(?:"[^"]*"[ \t]*)?$/gm
const EXTERNAL = /^([a-z][a-z0-9+.-]*:|\/\/|#)/i

/** Relative link targets in Markdown, without anchors; code spans and fences are ignored. */
export function relativeLinks(markdown: string): string[] {
  const prose = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '')
  const targets = [...prose.matchAll(INLINE), ...prose.matchAll(REFERENCE)].map((m) => m[1])
  return targets.filter((t) => !EXTERNAL.test(t)).map((t) => decodeURIComponent(t.split(/[#?]/, 1)[0])).filter(Boolean)
}

/** Broken links; a link to a file that `held` names is added to `heldLinks` instead (a file held back from the checkout). */
export function brokenLinks(files: string[], exists: (path: string) => boolean, read: (path: string) => string, held?: Set<string>, heldLinks: string[] = []): string[] {
  const problems: string[] = []
  for (const file of files) {
    for (const target of relativeLinks(read(file))) {
      const resolved = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(dirname(file), target))
      if (held?.has(resolved)) heldLinks.push(`${file}: link to ${target}, which is held for review and not published`)
      else if (resolved.startsWith('..') || !exists(resolved.replace(/\/$/, ''))) problems.push(`${file}: broken link to ${target}`)
    }
  }
  return problems
}

/** Tracked files that belong in the private documentation repository, not in this one. */
export function strayDocumentation(tracked: string[]): string[] {
  return tracked.filter((path) => path.startsWith('docs/') || path === 'DESIGN.md')
}

/** The tracked files of a checkout. */
export function trackedFiles(root: string): string[] {
  const listed = Bun.spawnSync(['git', '-C', root, 'ls-files', '-z'], { stdout: 'pipe', stderr: 'pipe' })
  if (listed.exitCode !== 0) throw new Error(`${root} is not a Git checkout: ${listed.stderr.toString().trim()}`)
  return listed.stdout.toString().split('\0').filter(Boolean)
}

/** Tracked files and the directories that contain them. */
export function knownPaths(tracked: string[]): Set<string> {
  const known = new Set(tracked)
  for (const file of tracked) for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) known.add(dir)
  return known
}

/** The value of `--name value`, or undefined; a flag without its value is an error. */
export function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0) return undefined
  if (!args[at + 1] || args[at + 1].startsWith('--')) throw new Error(`${name} needs a directory`)
  return args[at + 1]
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const elsewhereRoot = option(args, '--root')
  const root = elsewhereRoot ?? '.'
  const also = option(args, '--also')
  const tracked = trackedFiles(root)
  // Without --root the checkout is this repository.
  const stray = elsewhereRoot ? [] : strayDocumentation(tracked)
  const known = knownPaths(tracked)
  const elsewhere = also ? knownPaths(trackedFiles(also)) : new Set<string>()
  const markdown = tracked.filter((f) => f.endsWith('.md') && existsSync(join(root, f)))
  const heldList = join(root, 'scripts/checks/held-for-review.txt')
  const held = new Set(existsSync(heldList) ? readFileSync(heldList, 'utf8').split('\n').map((line) => line.replace(/#.*/, '').trim()).filter(Boolean) : [])
  const heldLinks: string[] = []
  const problems = brokenLinks(markdown, (p) => known.has(p) || elsewhere.has(p), (p) => readFileSync(join(root, p), 'utf8'), held, heldLinks)
  for (const p of held) if (known.has(p)) problems.push(`${p} is held for review (scripts/checks/held-for-review.txt) but is tracked`)
  console.log(`${markdown.length} Markdown files checked; ${problems.length} broken relative links${heldLinks.length ? `, ${heldLinks.length} links to held documents (not a pass and not a failure)` : ''}.`)
  for (const p of heldLinks) console.log(`- ${p}`)
  for (const p of problems) console.log(`- ${p}`)
  if (stray.length) {
    console.log(`${stray.length} tracked files are documentation, which this repository does not hold: move them to vietstar-docs.`)
    for (const p of stray.slice(0, 20)) console.log(`- ${p}`)
  }
  process.exit(problems.length || stray.length ? 1 : 0)
}

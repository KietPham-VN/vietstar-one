// Documentation check (the `docs` job): every relative link in a tracked
// Markdown file must point at a tracked file or directory.
//   bun scripts/ci/docs.ts

import { existsSync, readFileSync } from 'node:fs'
import { dirname, posix } from 'node:path'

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

export function brokenLinks(files: string[], exists: (path: string) => boolean, read: (path: string) => string): string[] {
  const problems: string[] = []
  for (const file of files) {
    for (const target of relativeLinks(read(file))) {
      const resolved = target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(dirname(file), target))
      if (resolved.startsWith('..') || !exists(resolved.replace(/\/$/, ''))) problems.push(`${file}: broken link to ${target}`)
    }
  }
  return problems
}

if (import.meta.main) {
  const tracked = Bun.spawnSync(['git', 'ls-files', '-z'], { stdout: 'pipe' }).stdout.toString().split('\0').filter(Boolean)
  const known = new Set(tracked)
  for (const file of tracked) for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) known.add(dir)
  const markdown = tracked.filter((f) => f.endsWith('.md') && existsSync(f))
  const problems = brokenLinks(markdown, (p) => known.has(p), (p) => readFileSync(p, 'utf8'))
  console.log(`${markdown.length} Markdown files checked; ${problems.length} broken relative links.`)
  for (const p of problems) console.log(`- ${p}`)
  process.exit(problems.length ? 1 : 0)
}

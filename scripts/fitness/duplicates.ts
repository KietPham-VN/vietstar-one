// F10 — duplicated blocks (advisory only). Similar code is not always shared
// responsibility (see docs/plans/phase-05.4-codebase-refactoring.md §7), so this
// reports clone groups for review and never fails.
//   bun scripts/fitness/duplicates.ts [--window 8]

import { categorize, read, report, trackedFiles } from './common'

const windowArg = process.argv.indexOf('--window')
const WINDOW = windowArg > 0 ? Number(process.argv[windowArg + 1]) : 8
const SKIP = /^(\/\/|#|use |import |export \{|\}|\)|\]|\*)/

function normalize(line: string): string {
  return line.trim().replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, '"S"')
}

const seen = new Map<string, { file: string; line: number }[]>()
let scanned = 0
for (const file of trackedFiles()) {
  const category = categorize(file)
  if (!category || category === 'csharp-test' || category === 'web-test') continue
  scanned++
  const kept = read(file)
    .split(/\r?\n/)
    .map((text, i) => ({ text: normalize(text), line: i + 1 }))
    .filter(({ text }) => text.length > 3 && !SKIP.test(text))
  for (let i = 0; i + WINDOW <= kept.length; i++) {
    const key = kept.slice(i, i + WINDOW).map((k) => k.text).join('\n')
    const list = seen.get(key) ?? []
    list.push({ file, line: kept[i].line })
    seen.set(key, list)
  }
}

// Collapse overlapping windows into one group per set of files.
const groups = new Map<string, { size: number; where: Set<string> }>()
for (const occurrences of seen.values()) {
  const places = new Set(occurrences.map((o) => `${o.file}:${o.line}`))
  if (places.size < 2) continue
  const key = [...new Set(occurrences.map((o) => o.file))].sort((a, b) => (a < b ? -1 : Number(a > b))).join(' ')
  const group = groups.get(key) ?? { size: WINDOW - 1, where: new Set<string>() }
  group.size++
  for (const p of places) group.where.add(p)
  groups.set(key, group)
}

const ranked = [...groups.values()].sort((a, b) => b.size - a.size)
report('Duplicate blocks (F10, advisory)', [
  `${scanned} authored files, ${ranked.length} clone groups of ${WINDOW}+ normalized lines (tests, generated code and dictionaries excluded).`,
  ...ranked.slice(0, 15).map((g) => `- ~${g.size} lines: ${[...g.where].slice(0, 4).join(', ')}${g.where.size > 4 ? ', …' : ''}`),
])

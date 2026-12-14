// The aggregate CI status decision (task test:ci).

import { describe, expect, test } from 'bun:test'
import { JOB_IDS } from './rules'
import { evaluate, type Need } from './status'

function needs(planned: string[], results: Record<string, string> = {}, detection = 'success'): Record<string, Need> {
  const all: Record<string, Need> = { changes: { result: detection, outputs: { jobs: JSON.stringify(planned) } } }
  for (const job of JOB_IDS) all[job] = { result: results[job] ?? (planned.includes(job) ? 'success' : 'skipped') }
  return all
}

describe('CI status', () => {
  test('passes when planned jobs succeed and the rest are skipped', () => {
    const v = evaluate(needs(['docs']))
    expect(v.ok).toBe(true)
    expect(v.rows.find((r) => r.job === 'dotnet')?.verdict).toBe('skipped: not affected')
  })

  test('passes a documentation-only run with nothing else planned', () => {
    expect(evaluate(needs([])).ok).toBe(true)
  })

  test.each(['failure', 'cancelled'])('fails when a planned job ends %s', (result) => {
    const v = evaluate(needs(['dotnet', 'web-e2e'], { dotnet: result }))
    expect(v.ok).toBe(false)
    expect(v.problems).toEqual([`dotnet: ${result}`])
  })

  test('fails when a planned job was unexpectedly skipped', () => {
    const v = evaluate(needs(['dotnet'], { dotnet: 'skipped' }))
    expect(v.ok).toBe(false)
    expect(v.problems).toEqual(['dotnet: unexpectedly skipped'])
  })

  test('fails when change detection fails, even though every job was skipped', () => {
    const v = evaluate(needs([], {}, 'failure'))
    expect(v.ok).toBe(false)
    expect(v.problems[0]).toContain('change detection did not succeed')
  })

  test('fails when change detection gives no job list', () => {
    const all = needs([])
    all.changes = { result: 'success', outputs: {} }
    expect(evaluate(all).problems).toContain('change detection produced no job list')
  })

  test('fails when a job is missing from needs or unknown to the rules', () => {
    const all = needs([])
    delete all['supply-chain']
    all.extra = { result: 'success' }
    const v = evaluate(all)
    expect(v.ok).toBe(false)
    expect(v.problems).toEqual(['supply-chain is not listed in the status job\'s needs', 'extra is not a known job in scripts/ci/rules.ts'])
  })
})

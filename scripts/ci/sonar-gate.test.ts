// The stricter new-code gate of the sonar job (task test:ci).

import { describe, expect, test } from 'bun:test'
import { evaluate, measure, MIN_COVERAGE, type NewCode } from './sonar-gate'

const clean: NewCode = { coverage: 95, linesToCover: 40, duplication: 0, issues: 0, hotspots: 0 }
const pr = (code: Partial<NewCode>) => evaluate({ ...clean, ...code }, 'pull request 7', true)

describe('new code gate', () => {
  test('the coverage threshold is 90 %', () => {
    expect(MIN_COVERAGE).toBe(90)
  })

  test('a clean pull request passes, at the coverage threshold too', () => {
    expect(pr({}).ok).toBe(true)
    expect(pr({ coverage: 90 }).ok).toBe(true)
  })

  test('new code without a line to cover passes the coverage check', () => {
    expect(pr({ coverage: null, linesToCover: 0 }).ok).toBe(true)
  })

  test.each([
    ['Coverage', { coverage: 89.9 }],
    ['Duplication', { duplication: 0.4 }],
    ['Security hotspots to review', { hotspots: 1 }],
    ['Open issues', { issues: 2 }],
  ] as const)('%s fails a pull request', (name, code) => {
    const verdict = pr(code)
    expect(verdict.ok).toBe(false)
    expect(verdict.failed).toEqual([name])
    expect(verdict.text).toContain(': failed')
  })

  test('the summary lists every check', () => {
    const text = pr({ coverage: 88.888, linesToCover: 45, issues: 3 }).text
    expect(text).toContain('| Coverage | 88.9% of 45 lines | at least 90% | failed |')
    expect(text).toContain('| Duplication | 0.0% | 0.0% | passed |')
    expect(text).toContain('| Open issues | 3 | 0 | failed |')
  })

  test('a branch is reported, not failed', () => {
    const verdict = evaluate({ ...clean, coverage: 60, issues: 4 }, 'branch main', false)
    expect(verdict.ok).toBe(true)
    expect(verdict.text).toContain('reported only')
  })
})

describe('measures', () => {
  test('reads new-code values from periods, period or value', () => {
    const list = [
      { metric: 'new_coverage', periods: [{ index: 1, value: '88.88888888888889' }] },
      { metric: 'new_lines_to_cover', period: { value: '45' } },
      { metric: 'new_duplicated_lines_density', value: '0.0' },
    ]
    expect(measure(list, 'new_coverage')).toBeCloseTo(88.89, 2)
    expect(measure(list, 'new_lines_to_cover')).toBe(45)
    expect(measure(list, 'new_duplicated_lines_density')).toBe(0)
    expect(measure(list, 'missing')).toBeNull()
  })
})

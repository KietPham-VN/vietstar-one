// The coverage job-summary tables (task test:ci).

import { describe, expect, test } from 'bun:test'
import { cell, dotnetReport, webReport } from './coverage'

const counts = (lines: [number, number], branches: [number, number], methods: [number, number]) => ({
  coveredlines: lines[0],
  coverablelines: lines[1],
  coveredbranches: branches[0],
  totalbranches: branches[1],
  coveredmethods: methods[0],
  totalmethods: methods[1],
})

describe('coverage summary', () => {
  test('formats a percentage with the covered and total counts', () => {
    expect(cell({ covered: 2623, total: 3623 })).toBe('72.4% (2623/3623)')
    expect(cell({ covered: 0, total: 5 })).toBe('0.0% (0/5)')
  })

  test('shows n/a when there is nothing to cover', () => {
    expect(cell({ covered: 0, total: 0 })).toBe('n/a')
  })

  test('lists every .NET assembly by name with lines, branches and methods, then the total', () => {
    const text = dotnetReport({
      summary: counts([30, 40], [3, 8], [9, 10]),
      coverage: {
        assemblies: [
          { name: 'Vietstar.Identity', ...counts([20, 30], [3, 8], [6, 7]) },
          { name: 'Vietstar.Catalog', ...counts([10, 10], [0, 0], [3, 3]) },
        ],
      },
    })
    const rows = text.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| Assembly'))
    expect(rows).toEqual([
      '| Vietstar.Catalog | 100.0% (10/10) | n/a | 100.0% (3/3) |',
      '| Vietstar.Identity | 66.7% (20/30) | 37.5% (3/8) | 85.7% (6/7) |',
      '| **Total** | 75.0% (30/40) | 37.5% (3/8) | 90.0% (9/10) |',
    ])
  })

  test('reports the web totals for lines, branches, functions and statements', () => {
    const metric = (covered: number, total: number) => ({ covered, total })
    const text = webReport({
      total: { lines: metric(3, 4), branches: metric(1, 2), functions: metric(2, 2), statements: metric(5, 8) },
    })
    expect(text).toContain('| Lines | 75.0% (3/4) |')
    expect(text).toContain('| Branches | 50.0% (1/2) |')
    expect(text).toContain('| Functions | 100.0% (2/2) |')
    expect(text).toContain('| Statements | 62.5% (5/8) |')
  })
})

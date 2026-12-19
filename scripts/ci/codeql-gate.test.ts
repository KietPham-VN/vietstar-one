import { describe, expect, test } from 'bun:test'
import { blocking, type Sarif } from './codeql-gate'

const result = (ruleId: string, uri = 'src/A.cs', line = 3) => ({
  ruleId,
  message: { text: `${ruleId} here` },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: line } } }],
})

const sarif: Sarif = {
  runs: [
    {
      tool: {
        driver: { rules: [{ id: 'cs/sql-injection', properties: { 'security-severity': '8.8' } }, { id: 'cs/log-forging', properties: { 'security-severity': '6.1' } }] },
        extensions: [{ rules: [{ id: 'cs/path-injection', properties: { 'security-severity': '7.0' } }, { id: 'cs/quality' }] }],
      },
      results: [result('cs/sql-injection'), result('cs/log-forging'), result('cs/path-injection', 'src/B.cs', 9), result('cs/quality')],
    },
  ],
}

describe('codeql gate', () => {
  test('blocks high and critical findings, from the driver and the query packs', () => {
    expect(blocking(sarif)).toEqual([
      { rule: 'cs/sql-injection', severity: 8.8, where: 'src/A.cs:3', message: 'cs/sql-injection here' },
      { rule: 'cs/path-injection', severity: 7, where: 'src/B.cs:9', message: 'cs/path-injection here' },
    ])
  })

  test('medium, low and unrated findings stay in code scanning only', () => {
    expect(blocking({ runs: [{ tool: { driver: {} }, results: [result('cs/log-forging'), result('cs/quality')] }] })).toEqual([])
  })
})

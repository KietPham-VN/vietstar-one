// The outside uptime check (task test:ci): when a check fails, and one issue per outage.

import { describe, expect, test } from 'bun:test'
import { ATTEMPTS, certificate, check, decide, type Result } from './uptime'

const url = 'https://site.example.test/'
const quiet = async () => {}

describe('check', () => {
  test('one bad answer is not an outage', async () => {
    const answers = [502, 200]
    const result = await check('x', url, async () => ({ status: answers.shift() ?? 500 }), quiet)
    expect(result).toEqual({ name: 'x', ok: true, detail: 'HTTP 200' })
  })

  test('fails after every attempt failed, a redirect included', async () => {
    let calls = 0
    const result = await check('x', url, async () => ({ status: calls++ ? 302 : 503 }), quiet)
    expect(calls).toBe(ATTEMPTS)
    expect(result.ok).toBe(false)
  })

  test('an error never repeats the address', async () => {
    const result = await check('x', url, () => Promise.reject(new Error(`cannot reach ${url}`)), quiet)
    expect(result.ok).toBe(false)
    expect(result.detail).not.toContain('site.example.test')
  })
})

test('the certificate fails before it expires, and when it cannot be read', () => {
  const now = new Date('2026-12-24T00:00:00Z')
  expect(certificate(new Date('2027-01-24T00:00:00Z'), now).ok).toBe(true)
  expect(certificate(new Date('2026-12-28T00:00:00Z'), now)).toMatchObject({ ok: false, detail: '4 days left' })
  expect(certificate(null, now).ok).toBe(false)
})

describe('decide', () => {
  const up: Result = { name: 'a', ok: true, detail: 'HTTP 200' }
  const down: Result = { name: 'b', ok: false, detail: 'HTTP 502' }

  test('opens one issue per outage and closes it on recovery', () => {
    expect(decide([up, down], null, 'run')).toMatchObject({ kind: 'open', title: 'Site down from outside: b' })
    expect(decide([up, down], 7, 'run')).toEqual({ kind: 'none' })
    expect(decide([up], 7, 'run')).toMatchObject({ kind: 'close', issue: 7 })
    expect(decide([up], null, 'run')).toEqual({ kind: 'none' })
  })
})

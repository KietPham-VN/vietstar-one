import { expect, test } from 'bun:test'
import { afterSetUp, cpuCounters, cpuDelta, mebibytes, percentChange, percentile, summarize } from './stats.ts'

test('percentile takes the nearest rank', () => {
  const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
  expect(percentile(values, 50)).toBe(5)
  expect(percentile(values, 95)).toBe(10)
  expect(percentile(values, 99)).toBe(10)
  expect(percentile([7], 50)).toBe(7)
  expect(percentile([], 50)).toBe(0)
})

test('summarize counts failures apart from the latencies', () => {
  const summary = summarize([30, 10, 20, 40], 1, 2000)
  expect(summary).toEqual({ requests: 5, errors: 1, perSecond: 2, p50: 20, p95: 40, p99: 40, max: 40 })
  expect(summarize([], 0, 0).perSecond).toBe(0)
})

test('mebibytes reads docker stats sizes', () => {
  expect(mebibytes('111.2MiB / 1GiB')).toBe(111.2)
  expect(mebibytes('1.5GiB / 2GiB')).toBe(1536)
  expect(mebibytes('536KiB / 16MiB')).toBe(0.5)
  expect(mebibytes('')).toBe(0)
})

test('cpu counters and their difference', () => {
  const before = cpuCounters('usage_usec 1000000\nuser_usec 1\nnr_periods 10\nnr_throttled 2\nthrottled_usec 500000\n')
  const after = cpuCounters('usage_usec 3500000\nnr_periods 40\nnr_throttled 12\nthrottled_usec 2000000\n')
  expect(before).toEqual({ usageSeconds: 1, periods: 10, throttledPeriods: 2, throttledSeconds: 0.5 })
  expect(cpuDelta(before, after)).toEqual({ usageSeconds: 2.5, periods: 30, throttledPeriods: 10, throttledSeconds: 1.5 })
})

test('percent change', () => {
  expect(percentChange(200, 50)).toBe(-75)
  expect(percentChange(0, 50)).toBeUndefined()
})

test('afterSetUp reports the set-up time of a call that succeeds, fails or rejects', async () => {
  let clock = 0
  const now = () => clock
  const setUp = async () => void (clock += 40)
  const call = (ok: boolean) => async () => {
    clock += 100
    return { ok, bytes: 7 }
  }
  expect(await afterSetUp(setUp, call(true), now)).toEqual({ ok: true, bytes: 7, setUpMs: 40 })
  expect(await afterSetUp(setUp, call(false), now)).toEqual({ ok: false, bytes: 7, setUpMs: 40 })
  // The call rejects after the set-up: only the set-up time is excluded.
  const rejecting = async () => {
    clock += 100
    throw new Error('upload refused')
  }
  expect(await afterSetUp(setUp, rejecting, now)).toEqual({ ok: false, bytes: 0, setUpMs: 40 })
  // No set-up was needed and the call rejects: nothing is excluded.
  expect(await afterSetUp(async () => undefined, rejecting, now)).toEqual({ ok: false, bytes: 0, setUpMs: 0 })
  // The set-up itself rejects: all of it is set-up time.
  const failingSetUp = async () => {
    clock += 25
    throw new Error('no draft')
  }
  expect(await afterSetUp(failingSetUp, call(true), now)).toEqual({ ok: false, bytes: 0, setUpMs: 25 })
})

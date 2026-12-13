import { create } from '@bufbuild/protobuf'
import { DurationSchema } from '@bufbuild/protobuf/wkt'
import { SessionLifetimeSchema } from '@vietstar/api-client/identity/auth'
import { describe, expect, it } from 'vite-plus/test'
import { CHECK_MARGIN_MS, sessionCheckDelay, sessionDeadlines } from './session-lifetime'

const lifetime = (idleSeconds: number, absoluteSeconds: number, nanos = 0) =>
  create(SessionLifetimeSchema, {
    idleTimeout: create(DurationSchema, { seconds: BigInt(idleSeconds), nanos }),
    absoluteRemaining: create(DurationSchema, { seconds: BigInt(absoluteSeconds) }),
  })

describe('sessionDeadlines', () => {
  it('places the absolute end on this clock, relative to when the response arrived', () => {
    expect(sessionDeadlines(lifetime(1_800, 3_600, 500_000_000), 10_000)).toEqual({
      idleTimeoutMs: 1_800_500,
      absoluteExpiresAt: 3_610_000,
    })
  })

  it('has no deadlines without a usable lifetime', () => {
    expect(sessionDeadlines(undefined, 0)).toBeUndefined()
    expect(sessionDeadlines(lifetime(0, 3_600), 0)).toBeUndefined()
    expect(sessionDeadlines(create(SessionLifetimeSchema, { idleTimeout: { seconds: 60n } }), 0)).toBeUndefined()
  })
})

describe('sessionCheckDelay', () => {
  const deadlines = { idleTimeoutMs: 60_000, absoluteExpiresAt: 1_000_000 }

  it('waits until the idle timeout has passed since the last activity, plus a margin', () => {
    expect(sessionCheckDelay(deadlines, 100_000, 100_000)).toBe(60_000 + CHECK_MARGIN_MS)
    expect(sessionCheckDelay(deadlines, 100_000, 130_000)).toBe(30_000 + CHECK_MARGIN_MS)
    expect(sessionCheckDelay(deadlines, 100_000, 160_000 + CHECK_MARGIN_MS)).toBe(0)
  })

  it('never waits past the absolute end', () => {
    expect(sessionCheckDelay(deadlines, 990_000, 990_000)).toBe(10_000 + CHECK_MARGIN_MS)
  })

  it('is due at once after the device slept past the deadline', () => {
    expect(sessionCheckDelay(deadlines, 100_000, 5_000_000)).toBeLessThan(0)
  })
})

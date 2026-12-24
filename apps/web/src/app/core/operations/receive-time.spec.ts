import { afterEach, describe, expect, it } from 'vitest'
import { receiveTimeText, timeZoneLabel } from './receive-time'

const BROWSER_ZONE = process.env['TZ']

/** Runs the rest of the test as a browser in `zone`. */
function browserIn(zone: string): void {
  process.env['TZ'] = zone
}

afterEach(() => {
  if (BROWSER_ZONE === undefined) delete process.env['TZ']
  else process.env['TZ'] = BROWSER_ZONE
})

describe('receiveTimeText', () => {
  it('reads the time back in day/month/year with the zone of a Vietnam branch', () => {
    browserIn('Asia/Ho_Chi_Minh')
    expect(receiveTimeText('2026-12-24T17:58', 'Asia/Ho_Chi_Minh')).toBe('24/12/2026 17:58 · Giờ Việt Nam')
    expect(receiveTimeText('2026-01-02T00:05', 'Asia/Saigon')).toBe('02/01/2026 00:05 · Giờ Việt Nam')
  })

  it('converts from the zone of the browser without moving the instant', () => {
    browserIn('America/New_York')
    expect(new Date('2026-12-24T17:58').toISOString()).toBe('2026-12-24T22:58:00.000Z')
    expect(receiveTimeText('2026-12-24T17:58', 'Asia/Ho_Chi_Minh')).toBe(
      '25/12/2026 05:58 · Giờ Việt Nam. Ô nhập dùng giờ của thiết bị này.',
    )
  })

  it('names another branch zone by its identifier', () => {
    browserIn('Asia/Ho_Chi_Minh')
    expect(receiveTimeText('2026-12-24T17:58', 'Asia/Tokyo')).toBe(
      '24/12/2026 19:58 · Múi giờ Asia/Tokyo. Ô nhập dùng giờ của thiết bị này.',
    )
    // The same clock under another name needs no note.
    expect(receiveTimeText('2026-12-24T17:58', 'Asia/Bangkok')).toBe('24/12/2026 17:58 · Múi giờ Asia/Bangkok')
    expect(timeZoneLabel('Asia/Ho_Chi_Minh')).toBe('Giờ Việt Nam')
  })

  it('says nothing without a branch or a complete time', () => {
    expect(receiveTimeText('2026-12-24T17:58', undefined)).toBeUndefined()
    expect(receiveTimeText('', 'Asia/Ho_Chi_Minh')).toBeUndefined()
  })
})

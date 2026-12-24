import { timestampFromDate } from '@bufbuild/protobuf/wkt'
import { describe, expect, it } from 'vitest'
import { branchDateTime, shiftStart } from './shift-time'

const ZONE = 'Asia/Ho_Chi_Minh'
const utc = (text: string) => new Date(`${text}Z`)
const start = (opened: string, now: string, zone = ZONE) => shiftStart(timestampFromDate(utc(opened)), zone, utc(now))

describe('shiftStart', () => {
  it('names the day of a shift opened today', () => {
    expect(start('2026-12-20T01:00:00', '2026-12-20T03:00:00')).toBe('hôm nay, 08:00 (20/12/2026)')
  })

  it('turns to yesterday at midnight of the branch, not of UTC', () => {
    // 21:15 at the branch; midnight there is 17:00 UTC.
    expect(start('2026-12-19T14:15:00', '2026-12-19T16:59:00')).toBe('hôm nay, 21:15 (19/12/2026)')
    expect(start('2026-12-19T14:15:00', '2026-12-19T17:00:00')).toBe('hôm qua, 21:15 (19/12/2026)')
    // UTC midnight changes nothing at the branch.
    expect(start('2026-12-19T23:30:00', '2026-12-20T00:30:00')).toBe('hôm nay, 06:30 (20/12/2026)')
  })

  it('writes midnight as 00:00 and crosses months and years', () => {
    expect(start('2026-12-31T16:59:00', '2026-12-31T17:00:00')).toBe('hôm qua, 23:59 (31/12/2026)')
    expect(start('2026-12-31T17:00:00', '2026-12-31T18:00:00')).toBe('hôm nay, 00:00 (01/01/2027)')
  })

  it('gives the date alone for an older shift', () => {
    expect(start('2026-12-18T14:15:00', '2026-12-20T03:00:00')).toBe('21:15 ngày 18/12/2026')
  })

  it('follows the time zone given', () => {
    expect(start('2026-12-19T14:15:00', '2026-12-19T17:00:00', 'UTC')).toBe('hôm nay, 14:15 (19/12/2026)')
    expect(branchDateTime(timestampFromDate(utc('2026-12-19T17:00:00')), ZONE)).toBe('20/12/2026 00:00')
  })
})

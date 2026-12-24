import { type Timestamp, timestampDate } from '@bufbuild/protobuf/wkt'
import { BUSINESS_TIME_ZONE } from '../format/format'
import { businessDate, formatBusinessDate } from './values'

/** The time zone of a branch that names none (every branch of 06.1 is at UTC+07:00). */
export const DEFAULT_TIME_ZONE = BUSINESS_TIME_ZONE

/** `21:15` in `timeZone`, whatever the browser's own zone. */
export function branchClock(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at)
}

/** `19/12/2026 21:15` in the branch's time zone. */
export function branchDateTime(at: Timestamp, timeZone: string): string {
  const date = timestampDate(at)
  return `${formatBusinessDate(businessDate(timeZone, date))} ${branchClock(date, timeZone)}`
}

/** The calendar day before `day` (`YYYY-MM-DD`). */
function dayBefore(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - 1)
  return date.toISOString().slice(0, 10)
}

/**
 * When a shift started, always with its full date: `hôm nay, 08:00 (20/12/2026)`, `hôm qua, 21:15 (19/12/2026)`, or
 * `21:15 ngày 18/12/2026`. Days are the branch's calendar days, not the browser's.
 */
export function shiftStart(openedAt: Timestamp, timeZone: string, now: Date): string {
  const at = timestampDate(openedAt)
  const day = businessDate(timeZone, at)
  const today = businessDate(timeZone, now)
  const clock = branchClock(at, timeZone)
  const date = formatBusinessDate(day)
  if (day === today) return `hôm nay, ${clock} (${date})`
  if (day === dayBefore(today)) return `hôm qua, ${clock} (${date})`
  return `${clock} ngày ${date}`
}

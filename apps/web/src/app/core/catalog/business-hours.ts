import type { MessageInitShape } from '@bufbuild/protobuf'
import { type SiteContact, Weekday } from '@vietstar/api-client/catalog'
import type { UpdateSiteContactRequestSchema } from '@vietstar/api-client/catalog/site'
import { parseTime } from '../format/time-of-day'

// The website's weekly opening hours while staff edit them. Times are wall-clock texts ("HH:mm") of the shop's time zone
// from the server to the screen and back: no Date, so the device's own zone cannot move them.

/** The only time zone the server accepts. */
export const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh'
/** The server's limit for one day. */
export const MAX_INTERVALS = 6

/** The week in the order of the server's days. */
export const WEEK = [
  { weekday: Weekday.MONDAY, label: 'Thứ hai' },
  { weekday: Weekday.TUESDAY, label: 'Thứ ba' },
  { weekday: Weekday.WEDNESDAY, label: 'Thứ tư' },
  { weekday: Weekday.THURSDAY, label: 'Thứ năm' },
  { weekday: Weekday.FRIDAY, label: 'Thứ sáu' },
  { weekday: Weekday.SATURDAY, label: 'Thứ bảy' },
  { weekday: Weekday.SUNDAY, label: 'Chủ nhật' },
] as const

export interface IntervalDraft {
  opensAt: string
  closesAt: string
}

export interface DayDraft {
  /** `null` until staff choose: a new week says nothing about any day. */
  open: boolean | null
  /** Kept while the day is closed, so that opening it again brings them back; only an open day's count. */
  intervals: IntervalDraft[]
}

export interface HoursDraft {
  /** No hours; the free text saved before the weekly schedule existed; a week. */
  mode: 'none' | 'text' | 'week'
  text: string
  /** Seven days in `week` mode, in the order of `WEEK`; none otherwise. */
  days: DayDraft[]
}

export const NO_HOURS: HoursDraft = { mode: 'none', text: '', days: [] }

const emptyInterval = (): IntervalDraft => ({ opensAt: '', closesAt: '' })

export function emptyWeek(): DayDraft[] {
  return WEEK.map(() => ({ open: null, intervals: [emptyInterval()] }))
}

/** The saved hours as the form edits them. */
export function hoursOf({ businessSchedule, businessHours }: SiteContact): HoursDraft {
  if (businessSchedule) {
    const days = WEEK.map(({ weekday }) => {
      const saved = businessSchedule.days.find((day) => day.weekday === weekday)
      const intervals = (saved?.intervals ?? []).map(({ opensAt, closesAt }) => ({ opensAt, closesAt }))
      return { open: saved?.open ?? null, intervals: intervals.length > 0 ? intervals : [emptyInterval()] }
    })
    return { mode: 'week', text: '', days }
  }
  return businessHours ? { mode: 'text', text: businessHours, days: [] } : NO_HOURS
}

/** The part of the save request that says what happens to the hours. The free text is sent back as it is. */
export function hoursRequest(
  hours: HoursDraft,
): Pick<MessageInitShape<typeof UpdateSiteContactRequestSchema>, 'businessHours' | 'businessHoursChange'> {
  switch (hours.mode) {
    case 'text':
      return { businessHours: hours.text }
    case 'none':
      return { businessHoursChange: { case: 'clearBusinessHours', value: true } }
    case 'week':
      return {
        businessHoursChange: {
          case: 'setBusinessSchedule',
          value: {
            timeZone: BUSINESS_TIME_ZONE,
            days: WEEK.map(({ weekday }, index) => {
              const day = hours.days[index]
              return { weekday, open: day?.open === true, intervals: day?.open ? day.intervals : [] }
            }),
          },
        },
      }
  }
}

const intervalText = ({ opensAt, closesAt }: IntervalDraft) => `${opensAt}–${closesAt}`

function intervalProblem({ opensAt, closesAt }: IntervalDraft): string | undefined {
  const wrong = [opensAt, closesAt].find((time) => time && !parseTime(time))
  if (wrong) return `“${wrong}” không phải giờ hợp lệ. Nhập giờ theo dạng 24 giờ, ví dụ 07:00.`
  if (!opensAt || !closesAt) return 'Nhập đủ giờ mở cửa và giờ đóng cửa.'
  if (opensAt >= closesAt) return 'Giờ đóng cửa phải sau giờ mở cửa trong cùng ngày. Chưa hỗ trợ khoảng giờ qua nửa đêm.'
  return undefined
}

/** What is wrong with a day, by the server's rules, and the intervals (by position) it is about. */
export function dayProblem({ open, intervals }: DayDraft): { message: string; intervals: number[] } | undefined {
  if (open === null) return { message: 'Chọn Mở cửa hoặc Nghỉ.', intervals: [] }
  if (!open) return undefined
  for (const [index, interval] of intervals.entries()) {
    const message = intervalProblem(interval)
    if (message) return { message, intervals: [index] }
  }
  const inOrder = [...intervals.entries()].sort(([, a], [, b]) => a.opensAt.localeCompare(b.opensAt))
  for (const [position, [index, interval]] of inOrder.entries()) {
    const next = inOrder[position + 1]
    if (next && next[1].opensAt < interval.closesAt) {
      const [first, second] = [intervalText(interval), intervalText(next[1])]
      const message = first === second ? `Khoảng ${first} bị lặp lại.` : `Khoảng ${first} và ${second} chồng lên nhau.`
      return { message, intervals: [index, next[0]] }
    }
  }
  return undefined
}

/** A day's hours in one line, in time order; empty while nothing is chosen. */
export function dayText({ open, intervals }: DayDraft): string {
  if (open === null) return ''
  if (!open) return 'Nghỉ'
  return intervals
    .map(intervalText)
    .sort((a, b) => a.localeCompare(b))
    .join(', ')
}

/** The days a copy of `source` would change although staff already chose something else for them. */
export function overwrittenDays(days: readonly DayDraft[], source: DayDraft, targets: readonly number[]): number[] {
  return targets.filter((index) => {
    const target = days[index]
    return target && target.open !== null && dayText(target) !== dayText(source)
  })
}

/** An independent copy: editing it leaves `source` alone. */
export function copyDay({ open, intervals }: DayDraft): DayDraft {
  return { open, intervals: intervals.map(({ opensAt, closesAt }) => ({ opensAt, closesAt })) }
}

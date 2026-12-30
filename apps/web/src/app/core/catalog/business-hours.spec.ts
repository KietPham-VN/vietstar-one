import { create } from '@bufbuild/protobuf'
import { SiteContactSchema, Weekday } from '@vietstar/api-client/catalog'
import { describe, expect, it } from 'vitest'
import {
  copyDay,
  type DayDraft,
  dayProblem,
  dayText,
  emptyWeek,
  hoursOf,
  hoursRequest,
  NO_HOURS,
  overwrittenDays,
  WEEK,
} from './business-hours'

const open = (...intervals: [string, string][]): DayDraft => ({
  open: true,
  intervals: intervals.map(([opensAt, closesAt]) => ({ opensAt, closesAt })),
})
const closed: DayDraft = { open: false, intervals: [{ opensAt: '', closesAt: '' }] }

describe('dayProblem', () => {
  it('accepts a day, split shifts in any order, a break of no length and a closed day', () => {
    expect(dayProblem(open(['07:00', '17:00']))).toBeUndefined()
    expect(dayProblem(open(['13:00', '22:00'], ['07:00', '11:30']))).toBeUndefined()
    expect(dayProblem(open(['07:00', '11:30'], ['11:30', '17:00']))).toBeUndefined()
    expect(dayProblem(closed)).toBeUndefined()
  })

  it('refuses overlapping intervals and names both', () => {
    expect(dayProblem(open(['07:00', '11:30'], ['11:00', '17:00']))).toEqual({
      message: 'Khoảng 07:00–11:30 và 11:00–17:00 chồng lên nhau.',
      intervals: [0, 1],
    })
    // One interval inside another that is not its neighbour in the list.
    expect(dayProblem(open(['12:00', '13:00'], ['20:00', '21:00'], ['07:00', '19:00']))?.intervals).toEqual([2, 0])
  })

  it('refuses a repeated interval', () => {
    expect(dayProblem(open(['07:00', '11:30'], ['07:00', '11:30']))?.message).toBe('Khoảng 07:00–11:30 bị lặp lại.')
  })

  it.each([
    ['22:00', '02:00'],
    ['07:00', '07:00'],
  ])('refuses %s to %s: closing comes after opening on the same day', (opensAt, closesAt) => {
    expect(dayProblem(open([opensAt, closesAt]))).toEqual({
      message: 'Giờ đóng cửa phải sau giờ mở cửa trong cùng ngày. Chưa hỗ trợ khoảng giờ qua nửa đêm.',
      intervals: [0],
    })
  })

  it('refuses a missing time, a text that is no time and a day without a choice', () => {
    expect(dayProblem(open(['07:00', '']))?.message).toBe('Nhập đủ giờ mở cửa và giờ đóng cửa.')
    expect(dayProblem(open(['07:00', '17:00'], ['25:00', '26:00']))).toEqual({
      message: '“25:00” không phải giờ hợp lệ. Nhập giờ theo dạng 24 giờ, ví dụ 07:00.',
      intervals: [1],
    })
    expect(emptyWeek().map((day) => dayProblem(day)?.message)).toEqual(Array.from({ length: 7 }, () => 'Chọn Mở cửa hoặc Nghỉ.'))
  })
})

describe('dayText', () => {
  it('lists the intervals in time order and says closed', () => {
    expect(dayText(open(['13:00', '22:00'], ['07:00', '11:30']))).toBe('07:00–11:30, 13:00–22:00')
    expect(dayText(closed)).toBe('Nghỉ')
    expect(dayText({ open: null, intervals: [] })).toBe('')
  })
})

describe('copying a day', () => {
  it('reports the days that lose something else, not the equal or untouched ones', () => {
    const days = [open(['07:00', '17:00']), open(['07:00', '17:00']), closed, { open: null, intervals: [] }, open(['08:00', '12:00'])]
    expect(overwrittenDays(days, days[0] ?? closed, [1, 2, 3, 4])).toEqual([2, 4])
  })

  it('gives the copy times of its own', () => {
    const source = open(['07:00', '17:00'])
    const copy = copyDay(source)
    const [interval] = copy.intervals
    if (interval) interval.opensAt = '09:00'
    expect(source.intervals[0]?.opensAt).toBe('07:00')
  })
})

describe('the saved hours', () => {
  it('are none, the old text or a week', () => {
    expect(hoursOf(create(SiteContactSchema, {}))).toEqual(NO_HOURS)
    expect(hoursOf(create(SiteContactSchema, { businessHours: '8:00 – 17:30' }))).toEqual({ mode: 'text', text: '8:00 – 17:30', days: [] })
    const week = hoursOf(
      create(SiteContactSchema, {
        businessHours: 'Thứ hai: 07:00–17:00',
        businessSchedule: {
          timeZone: 'Asia/Ho_Chi_Minh',
          // In no particular order: the weekday says which day it is.
          days: [...WEEK].reverse().map(({ weekday }) => ({
            weekday,
            open: weekday === Weekday.MONDAY,
            intervals: weekday === Weekday.MONDAY ? [{ opensAt: '07:00', closesAt: '17:00' }] : [],
          })),
        },
      }),
    )
    expect(week.mode).toBe('week')
    expect(week.days.map(dayText)).toEqual(['07:00–17:00', 'Nghỉ', 'Nghỉ', 'Nghỉ', 'Nghỉ', 'Nghỉ', 'Nghỉ'])
  })

  it('go back as the unchanged text, a removal, or seven days without the times of closed ones', () => {
    expect(hoursRequest({ mode: 'text', text: '8:00 – 17:30', days: [] })).toEqual({ businessHours: '8:00 – 17:30' })
    expect(hoursRequest(NO_HOURS)).toEqual({ businessHoursChange: { case: 'clearBusinessHours', value: true } })
    const days = WEEK.map(() => ({ open: false, intervals: [{ opensAt: '07:00', closesAt: '17:00' }] }))
    const request = hoursRequest({ mode: 'week', text: '', days: [open(['07:00', '17:00']), ...days.slice(1)] })
    expect(request).toEqual({
      businessHoursChange: {
        case: 'setBusinessSchedule',
        value: {
          timeZone: 'Asia/Ho_Chi_Minh',
          days: WEEK.map(({ weekday }, index) => ({
            weekday,
            open: index === 0,
            intervals: index === 0 ? [{ opensAt: '07:00', closesAt: '17:00' }] : [],
          })),
        },
      },
    })
  })
})

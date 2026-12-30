import { afterEach, describe, expect, it } from 'vitest'
import { dateToTime, parseTime, timeToDate } from './time-of-day'

describe('parseTime', () => {
  it.each([
    ['07:00', '07:00'],
    ['7:00', '07:00'],
    ['7h30', '07:30'],
    ['7.05', '07:05'],
    ['0700', '07:00'],
    [' 23:59 ', '23:59'],
    ['00:00', '00:00'],
  ])('reads %s as %s', (typed, time) => {
    expect(parseTime(typed)).toBe(time)
  })

  it.each(['', '7', '24:00', '12:60', '7:0', '07:00:00', '7 giờ', '-1:00', '7:00 PM'])('refuses “%s”', (typed) => {
    expect(parseTime(typed)).toBeUndefined()
  })
})

describe('a time as a date for the picker', () => {
  const zone = process.env['TZ']
  afterEach(() => {
    if (zone === undefined) delete process.env['TZ']
    else process.env['TZ'] = zone
  })

  it.each(['UTC', 'Asia/Ho_Chi_Minh', 'America/New_York', 'Pacific/Apia'])('keeps every hour on a device in %s', (device) => {
    process.env['TZ'] = device
    for (let hour = 0; hour < 24; hour++) {
      const time = `${String(hour).padStart(2, '0')}:30`
      const date = timeToDate(time)
      expect(date?.getHours()).toBe(hour)
      expect(date && dateToTime(date)).toBe(time)
    }
  })

  it('has no date for a text that is not a time', () => {
    expect(timeToDate('')).toBeNull()
    expect(timeToDate('25:00')).toBeNull()
  })
})

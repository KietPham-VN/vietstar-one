// Times of day as `HH:mm` texts, without a date or a time zone.

/** A typed time as `HH:mm`: `7:00`, `7h00` and `0700` are all 07:00. Nothing for what is not a time of a 24-hour day. */
export function parseTime(typed: string): string | undefined {
  const match = /^(\d{1,2})[:.h]?(\d{2})$/i.exec(typed.trim())
  if (!match) return undefined
  const [, hour = '', minute = ''] = match
  return Number(hour) < 24 && Number(minute) < 60 ? `${hour.padStart(2, '0')}:${minute}` : undefined
}

/** A `Date` a time picker can show the time with, on a day no time zone changes its clock. */
export function timeToDate(time: string): Date | null {
  const parsed = parseTime(time)
  return parsed ? new Date(2000, 0, 1, Number(parsed.slice(0, 2)), Number(parsed.slice(3))) : null
}

export function dateToTime(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

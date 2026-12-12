import { type Timestamp, timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'

export function localeFor(language: string): string {
  return language.startsWith('en') ? 'en-GB' : 'vi-VN'
}

const DATE_TIME_PARTS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}

/** `12/12/2026 08:30` (DESIGN.md: numeric day/month/year, 24-hour time) in local time. */
export function formatTimestamp(ts: Timestamp | undefined, language: string): string {
  if (!ts) return '—'
  const parts = new Intl.DateTimeFormat(localeFor(language), DATE_TIME_PARTS).formatToParts(timestampDate(ts))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')}/${part('month')}/${part('year')} ${part('hour')}:${part('minute')}`
}

/** Converts a `datetime-local` input value to a Timestamp; empty means none. */
export function timestampFromLocalInput(value: string): Timestamp | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : timestampFromDate(date)
}

/** File size for people: `850 kB`, `2,4 MB` (binary units, as the 10 MB upload limit). */
export function formatFileSize(bytes: number, language: string): string {
  const megabytes = bytes / (1024 * 1024)
  const [value, unit] = megabytes >= 1 ? [megabytes, 'megabyte'] : [Math.max(bytes / 1024, 0.1), 'kilobyte']
  return new Intl.NumberFormat(localeFor(language), { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(value)
}

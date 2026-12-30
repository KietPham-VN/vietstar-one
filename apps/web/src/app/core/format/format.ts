import { type Timestamp, timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt'

/** The zone of business days: the server filters audit days by it (`BusinessDate`), whatever the device's own zone. */
export const BUSINESS_TIME_ZONE = 'Asia/Ho_Chi_Minh'

const DATE_TIME_PARTS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}

/** `12/12/2026 08:30` (DESIGN.md: numeric day/month/year, 24-hour time) in `timeZone`, or in local time. */
export function formatTimestamp(ts: Timestamp | undefined, timeZone?: string): string {
  if (!ts) return '—'
  const parts = new Intl.DateTimeFormat('vi-VN', { ...DATE_TIME_PARTS, timeZone }).formatToParts(timestampDate(ts))
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')}/${part('month')}/${part('year')} ${part('hour')}:${part('minute')}`
}

/** Converts a local day and time (`YYYY-MM-DDThh:mm`) to a Timestamp; empty means none. */
export function timestampFromLocalInput(value: string): Timestamp | undefined {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : timestampFromDate(date)
}

/** File size for people: `850 kB`, `2,4 MB` (binary units, as the 10 MB upload limit). */
export function formatFileSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024)
  const [value, unit] = megabytes >= 1 ? [megabytes, 'megabyte'] : [Math.max(bytes / 1024, 0.1), 'kilobyte']
  return new Intl.NumberFormat('vi-VN', { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: 1 }).format(value)
}

/** Avatar letters: the first letters of the last two words (`Nguyễn Văn An` → `VA`), or `?`. */
export function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(-2)
      .map((part) => part[0]?.toUpperCase())
      .join('') || '?'
  )
}

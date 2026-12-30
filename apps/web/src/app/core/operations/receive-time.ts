const VIETNAM_ZONES: ReadonlySet<string> = new Set(['Asia/Ho_Chi_Minh', 'Asia/Saigon'])

/** `Giờ Việt Nam` for a branch in Vietnam, the zone's identifier otherwise. */
export function timeZoneLabel(timeZone: string): string {
  return VIETNAM_ZONES.has(timeZone) ? 'Giờ Việt Nam' : `Múi giờ ${timeZone}`
}

/** `24/12/2026 17:58` at `instant` in `timeZone` (the browser's own zone when omitted), whatever the browser's language. */
function zonedDateTime(instant: Date, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('vi-VN', {
    timeZone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? ''
  return `${part('day')}/${part('month')}/${part('year')} ${part('hour')}:${part('minute')}`
}

/**
 * The time chosen in a date and time field (`2026-12-24T17:58`), read back in the branch's time zone:
 * `24/12/2026 17:58 · Giờ Việt Nam`. The field takes the time in the device's own zone, so when the two clocks differ
 * the text says which one it uses. For display only: the instant sent is `new Date(value)`, as here.
 */
export function receiveTimeText(value: string, timeZone: string | undefined): string | undefined {
  const instant = new Date(value)
  if (!timeZone || Number.isNaN(instant.getTime())) return undefined
  const atBranch = zonedDateTime(instant, timeZone)
  const text = `${atBranch} · ${timeZoneLabel(timeZone)}`
  return atBranch === zonedDateTime(instant) ? text : `${text}. Ô nhập dùng giờ của thiết bị này.`
}

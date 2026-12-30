// Apart from validation.ts: the public website needs the phone rules only.

const PHONE = /^[\d +().-]*$/

/**
 * Mirrors the server's rule for the website's phone and Zalo numbers
 * (catalog `SiteContact::parse`): digits with + ( ) . - and spaces, 8 to 15
 * digits. Empty means not given.
 */
export function isContactPhone(raw: string): boolean {
  const phone = raw.trim()
  if (!phone) return true
  const digits = phone.replace(/\D/g, '').length
  return PHONE.test(phone) && digits >= 8 && digits <= 15
}

const PHONE_ERROR = 'Số điện thoại gồm 8–15 chữ số; có thể dùng khoảng trắng và các ký tự + ( ) . -'

/** The website's own phone or Zalo number: optional, as `isContactPhone`, 40 characters at most. */
export function phoneError(value: string): string | undefined {
  if (!isContactPhone(value)) return PHONE_ERROR
  return Array.from(value.trim()).length > 40 ? 'Số điện thoại tối đa 40 ký tự.' : undefined
}

/** A number a visitor leaves on the website: required, otherwise the same rule as `phoneError`. */
export function requiredPhoneError(value: string): string | undefined {
  return value.trim() ? phoneError(value) : 'Vui lòng nhập số điện thoại.'
}

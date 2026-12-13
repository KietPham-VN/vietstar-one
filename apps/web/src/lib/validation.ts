import type { TFunction } from 'i18next'

export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/
/** Printable ASCII except the characters the server refuses in a local part. */
const EMAIL_LOCAL_PATTERN = /^[!#-'*+\--9=?A-Z^-~]{1,64}$/
const EMAIL_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const CONTROL = /\p{Cc}/u
const WHITESPACE = /\s/u
/** Anything but printable ASCII (space to tilde). */
const NOT_PRINTABLE_ASCII = /[^ -~]/

/** Counts Unicode code points, not UTF-16 units. */
function length(value: string): number {
  return [...value].length
}

export function requiredError(value: string, t: TFunction): string | undefined {
  return value.trim() ? undefined : t('validation.required')
}

/** Client-side hint only; the server enforces the password policy. */
export function newPasswordError(value: string, t: TFunction): string | undefined {
  if (!value) return t('validation.required')
  if (length(value) < PASSWORD_MIN_LENGTH) return t('validation.passwordMin')
  if (length(value) > PASSWORD_MAX_LENGTH) return t('validation.passwordMax')
  return undefined
}

export function confirmPasswordError(value: string, password: string, t: TFunction): string | undefined {
  if (!value) return t('validation.required')
  return value === password ? undefined : t('validation.passwordMismatch')
}

/** Lowercases ASCII letters only, as the server does (`to_ascii_lowercase`). */
function asciiLowercase(value: string): string {
  return value.replace(/[A-Z]/g, (letter) => letter.toLowerCase())
}

/**
 * Mirrors the server's account email rule (identity `EmailAddress::parse`):
 * ASCII only, a 1–64 character local part without `@"(),:;<>[\]`, and a
 * domain of at least two dot-separated labels of letters, digits and inner
 * hyphens, 254 characters in all.
 */
export function isAccountEmail(raw: string): boolean {
  const value = asciiLowercase(raw.trim())
  const at = value.indexOf('@')
  if (at < 0 || value.length > 254) return false
  const local = value.slice(0, at)
  const domain = value.slice(at + 1)
  const labels = domain.split('.')
  return (
    EMAIL_LOCAL_PATTERN.test(local) &&
    domain.length <= 253 &&
    labels.length >= 2 &&
    labels.every((label) => EMAIL_LABEL_PATTERN.test(label))
  )
}

/**
 * Mirrors the server's rule for the website's contact email (catalog
 * `SiteContact::parse`): ASCII without spaces or control characters, a
 * non-empty part before the first `@` and a dot after it, 254 characters at
 * most. Empty means not given.
 */
export function isContactEmail(raw: string): boolean {
  const value = raw.trim()
  if (!value) return true
  const at = value.indexOf('@')
  return (
    at > 0 &&
    value.slice(at + 1).includes('.') &&
    [...value].length <= 254 &&
    !WHITESPACE.test(value) &&
    !CONTROL.test(value) &&
    !NOT_PRINTABLE_ASCII.test(value)
  )
}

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

/**
 * Mirrors the server's rule for the website's map link: `https://`, no
 * whitespace or control characters, 500 characters at most. Empty means not
 * given.
 */
export function isMapUrl(raw: string): boolean {
  const value = raw.trim()
  if (!value) return true
  return value.startsWith('https://') && [...value].length <= 500 && !WHITESPACE.test(value) && !CONTROL.test(value)
}

export function emailError(value: string, t: TFunction): string | undefined {
  if (!value.trim()) return t('validation.required')
  return isAccountEmail(value) ? undefined : t('validation.email')
}

export function usernameError(value: string, t: TFunction): string | undefined {
  if (!value.trim()) return t('validation.required')
  return USERNAME_PATTERN.test(value.trim()) ? undefined : t('validation.username')
}

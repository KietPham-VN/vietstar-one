import type { TFunction } from 'i18next'

export const PASSWORD_MIN_LENGTH = 12
export const PASSWORD_MAX_LENGTH = 128
const USERNAME_PATTERN = /^[a-z0-9._-]{3,64}$/
// Deliberately loose: the server is authoritative for email validation.
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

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

export function emailError(value: string, t: TFunction): string | undefined {
  if (!value.trim()) return t('validation.required')
  return EMAIL_PATTERN.test(value.trim()) ? undefined : t('validation.email')
}

export function usernameError(value: string, t: TFunction): string | undefined {
  if (!value.trim()) return t('validation.required')
  return USERNAME_PATTERN.test(value.trim()) ? undefined : t('validation.username')
}

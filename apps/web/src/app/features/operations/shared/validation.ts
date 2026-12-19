import { requiredError } from '../../../core/format/validation'

/** A Signal Forms validation error from a message, or none. */
export function invalid(message: string | undefined) {
  return message ? { kind: 'invalid', message } : undefined
}

/** Required text of at most `max` characters once trimmed (the server's `Text.Fits`). */
export function textError(value: string, max: number): string | undefined {
  return requiredError(value) ?? (value.trim().length > max ? `Tối đa ${max} ký tự.` : undefined)
}

/** Optional text of at most `max` characters once trimmed (the server's `Text.FitsOptional`). */
export function optionalTextError(value: string, max: number): string | undefined {
  return value.trim().length > max ? `Tối đa ${max} ký tự.` : undefined
}

/** The message for a quantity that `parseQuantity` refused. */
export const QUANTITY_ERROR = 'Nhập số lớn hơn 0, phần thập phân dùng dấu phẩy (ví dụ 0,018), tối đa 3 chữ số thập phân.'

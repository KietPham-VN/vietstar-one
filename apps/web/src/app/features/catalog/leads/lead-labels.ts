import { ZaloStatus } from '@vietstar/api-client/catalog/leads'

/** The Zalo check's results: `code` in the address, `label` in the filter and in each row. */
export const ZALO_CHOICES = [
  { code: 'unchecked', value: ZaloStatus.UNCHECKED, label: 'Chưa kiểm tra' },
  { code: 'found', value: ZaloStatus.FOUND, label: 'Tìm thấy' },
  { code: 'not_found', value: ZaloStatus.NOT_FOUND, label: 'Không tìm thấy' },
] as const

export function zaloLabel(status: ZaloStatus): string {
  return ZALO_CHOICES.find((choice) => choice.value === status)?.label ?? 'Chưa kiểm tra'
}

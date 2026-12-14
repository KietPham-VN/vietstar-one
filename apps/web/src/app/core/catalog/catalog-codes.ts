// URL and translation codes for the catalog enums, as plain tuples: route
// guards and query parsing use them without loading the generated protobuf
// modules. catalog.ts maps each code to its enum value and a test checks that
// every enum value has one.

export const CATEGORY_KEYS = ['espresso_machine', 'grinder', 'brewer', 'water_treatment', 'accessory', 'spare_part'] as const
export type CategoryCode = (typeof CATEGORY_KEYS)[number]

export const CONDITION_KEYS = ['new', 'refurbished', 'used'] as const
export type ConditionCode = (typeof CONDITION_KEYS)[number]

export const STATUS_KEYS = ['draft', 'published', 'archived'] as const
export type StatusCode = (typeof STATUS_KEYS)[number]

export const CATEGORY_LABELS = {
  espresso_machine: 'Máy pha espresso',
  grinder: 'Máy xay cà phê',
  brewer: 'Thiết bị pha thủ công',
  water_treatment: 'Lọc nước',
  accessory: 'Phụ kiện',
  spare_part: 'Linh kiện thay thế',
  unspecified: 'Chưa phân loại',
} as const

export const CONDITION_LABELS = {
  new: 'Mới',
  refurbished: 'Tân trang',
  used: 'Đã qua sử dụng',
  unspecified: 'Chưa xác định',
} as const

export const PRODUCT_STATUS_LABELS = {
  draft: 'Bản nháp',
  published: 'Đang hiển thị',
  archived: 'Đã lưu trữ',
  unspecified: 'Không xác định',
} as const

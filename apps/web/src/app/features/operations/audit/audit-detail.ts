import { formatVnd } from '../../../core/operations/values'

/** The actions Operations records (ADR 0015), in the order the filter offers them. */
export const OPERATIONS_ACTIONS: readonly { action: string; label: string }[] = [
  { action: 'operations.branch.created', label: 'Tạo chi nhánh' },
  { action: 'operations.branch.updated', label: 'Sửa chi nhánh' },
  { action: 'operations.branch.deactivated', label: 'Ngừng hoạt động chi nhánh' },
  { action: 'operations.branch.reactivated', label: 'Kích hoạt lại chi nhánh' },
  { action: 'operations.branch_menu.item_listed', label: 'Bán món tại chi nhánh' },
  { action: 'operations.menu_category.created', label: 'Tạo danh mục thực đơn' },
  { action: 'operations.menu_item.created', label: 'Tạo món' },
  { action: 'operations.ingredient.created', label: 'Tạo nguyên liệu' },
  { action: 'operations.recipe.published', label: 'Ban hành công thức' },
  { action: 'operations.stock.received', label: 'Nhập kho' },
  { action: 'operations.shift.opened', label: 'Mở ca' },
  { action: 'operations.order.created', label: 'Tạo đơn' },
  { action: 'operations.order_line.added', label: 'Thêm món vào đơn' },
  { action: 'operations.order_line.preparation_started', label: 'Bắt đầu pha chế' },
  { action: 'operations.order_line.prepared', label: 'Pha chế xong' },
  { action: 'operations.order_line.served', label: 'Giao món' },
  { action: 'operations.payment.cash_collected', label: 'Thu tiền mặt' },
]

const ACTION_LABELS = new Map(OPERATIONS_ACTIONS.map((entry) => [entry.action, entry.label]))

/** An action's words, or the action itself for one this screen does not know yet. */
export function actionLabel(action: string): string {
  return ACTION_LABELS.get(action) ?? action
}

/** The detail fields, in words; amounts are whole VND, quantities base units (ADR 0015). */
const FIELDS: Record<string, { label: string; kind?: 'vnd' | 'id' | 'flag' }> = {
  code: { label: 'Mã' },
  name: { label: 'Tên' },
  address: { label: 'Địa chỉ' },
  active: { label: 'Hoạt động', kind: 'flag' },
  baseUnit: { label: 'Đơn vị' },
  categoryId: { label: 'Danh mục', kind: 'id' },
  itemId: { label: 'Món', kind: 'id' },
  variantId: { label: 'Cỡ món', kind: 'id' },
  ingredientId: { label: 'Nguyên liệu', kind: 'id' },
  orderId: { label: 'Đơn', kind: 'id' },
  variants: { label: 'Số cỡ' },
  version: { label: 'Phiên bản' },
  lines: { label: 'Số dòng' },
  quantity: { label: 'Số lượng' },
  unitCost: { label: 'Đơn giá', kind: 'vnd' },
  unitPrice: { label: 'Đơn giá', kind: 'vnd' },
  amount: { label: 'Số tiền', kind: 'vnd' },
  received: { label: 'Khách đưa', kind: 'vnd' },
  change: { label: 'Tiền thối', kind: 'vnd' },
  openingCash: { label: 'Tiền đầu ca', kind: 'vnd' },
  number: { label: 'Số đơn' },
  stockMovements: { label: 'Biến động kho' },
}

export interface DetailField {
  label: string
  value: string
  /** An identifier, shown short and in mono. */
  id?: boolean
}

function show(value: unknown, kind: 'vnd' | 'id' | 'flag' | undefined): string {
  if (value === null || value === undefined) return '—'
  if (kind === 'flag' || typeof value === 'boolean') return value === true ? 'Có' : 'Không'
  if (kind === 'vnd' && (typeof value === 'number' || typeof value === 'string')) {
    try {
      return `${formatVnd(BigInt(Math.trunc(Number(value))))} ₫`
    } catch {
      return String(value)
    }
  }
  if (kind === 'id' && typeof value === 'string') return value.slice(0, 8)
  if (typeof value === 'number') return value.toLocaleString('vi-VN')
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/** A record's detail as label and value pairs; a change shows "before → after". Unreadable detail shows nothing. */
export function detailFields(json: string): DetailField[] {
  if (!json) return []
  let detail: unknown
  try {
    detail = JSON.parse(json)
  } catch {
    return []
  }
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return []
  return Object.entries(detail as Record<string, unknown>).map(([key, value]) => {
    const field = FIELDS[key]
    const kind = field?.kind
    const label = field?.label ?? key
    if (value && typeof value === 'object' && 'before' in value && 'after' in value) {
      return { label, value: `${show(value.before, kind)} → ${show(value.after, kind)}` }
    }
    return { label, value: show(value, kind), id: kind === 'id' }
  })
}

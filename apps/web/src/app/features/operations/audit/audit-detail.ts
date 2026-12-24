import { formatVnd } from '../../../core/operations/values'
import { auditOptions } from '../../../shared/ui/audit-filters'

/** The actions Operations records (ADR 0015) by business area, and the resources they are about. */
export const OPERATIONS_AUDIT = auditOptions(
  {
    'Chi nhánh và bàn': {
      'operations.branch.created': 'Tạo chi nhánh',
      'operations.branch.updated': 'Sửa chi nhánh',
      'operations.branch.deactivated': 'Ngừng hoạt động chi nhánh',
      'operations.branch.reactivated': 'Kích hoạt lại chi nhánh',
      'operations.table.created': 'Tạo bàn',
      'operations.table.updated': 'Sửa bàn',
      'operations.table.status_changed': 'Đổi trạng thái bàn',
    },
    'Thực đơn': {
      'operations.menu_category.created': 'Tạo danh mục thực đơn',
      'operations.menu_category.updated': 'Sửa danh mục thực đơn',
      'operations.menu_category.status_changed': 'Đổi trạng thái danh mục thực đơn',
      'operations.menu_item.created': 'Tạo món',
      'operations.menu_item.updated': 'Sửa món',
      'operations.menu_item.status_changed': 'Đổi trạng thái món',
      'operations.menu_item.modifier_groups_set': 'Đặt nhóm tùy chọn của món',
      'operations.menu_variant.added': 'Thêm cỡ món',
      'operations.menu_variant.updated': 'Sửa cỡ món',
      'operations.modifier_group.created': 'Tạo nhóm tùy chọn',
      'operations.modifier_group.updated': 'Sửa nhóm tùy chọn',
      'operations.modifier_group.status_changed': 'Đổi trạng thái nhóm tùy chọn',
      'operations.modifier.added': 'Thêm tùy chọn',
      'operations.modifier.updated': 'Sửa tùy chọn',
    },
    'Bán món tại chi nhánh': {
      'operations.branch_menu.item_listed': 'Bán món tại chi nhánh',
      'operations.branch_menu.item_unlisted': 'Ngừng bán món tại chi nhánh',
      'operations.branch_menu.price_set': 'Đặt giá riêng của chi nhánh',
      'operations.branch_menu.item_sold_out_set': 'Đánh dấu món hết hàng',
      'operations.branch_menu.modifier_sold_out_set': 'Đánh dấu tùy chọn hết hàng',
    },
    'Nguyên liệu và công thức': {
      'operations.ingredient.created': 'Tạo nguyên liệu',
      'operations.ingredient.updated': 'Sửa nguyên liệu',
      'operations.ingredient.status_changed': 'Đổi trạng thái nguyên liệu',
      'operations.ingredient.pack_units_set': 'Đặt đơn vị nhập của nguyên liệu',
      'operations.recipe.published': 'Ban hành công thức',
      'operations.recipe.withdrawn': 'Thu hồi công thức riêng của chi nhánh',
    },
    Kho: {
      'operations.stock.received': 'Nhập kho',
    },
    'Ca, đơn và thu tiền': {
      'operations.shift.opened': 'Mở ca',
      'operations.order.created': 'Tạo đơn',
      'operations.order_line.added': 'Thêm món vào đơn',
      'operations.order_line.preparation_started': 'Bắt đầu pha chế',
      'operations.order_line.prepared': 'Pha chế xong',
      'operations.order_line.served': 'Giao món',
      'operations.payment.cash_collected': 'Thu tiền mặt',
    },
  },
  {
    'operations.branch': 'Chi nhánh',
    'operations.table': 'Bàn',
    'operations.menu_category': 'Danh mục thực đơn',
    'operations.menu_item': 'Món',
    'operations.menu_variant': 'Cỡ món',
    'operations.modifier_group': 'Nhóm tùy chọn',
    'operations.modifier': 'Tùy chọn',
    'operations.ingredient': 'Nguyên liệu',
    'operations.recipe': 'Công thức',
    'operations.stock_movement': 'Biến động kho',
    'operations.shift': 'Ca',
    'operations.order': 'Đơn',
    'operations.order_line': 'Món trong đơn',
    'operations.payment': 'Khoản thu',
  },
)

/** An action's words; one this screen does not know yet is "khác", never its recorded code. */
export function actionLabel(action: string): string {
  return OPERATIONS_AUDIT.actionLabels.get(action) ?? 'Hành động khác'
}

type Kind = 'vnd' | 'id' | 'flag' | 'word'

/** The detail fields, in words; amounts are whole VND, quantities base units (ADR 0015). */
const FIELDS: Record<string, { label: string; kind?: Kind }> = {
  code: { label: 'Mã' },
  name: { label: 'Tên' },
  address: { label: 'Địa chỉ' },
  active: { label: 'Hoạt động', kind: 'flag' },
  soldOut: { label: 'Hết hàng', kind: 'flag' },
  baseUnit: { label: 'Đơn vị', kind: 'word' },
  kind: { label: 'Loại', kind: 'word' },
  categoryId: { label: 'Danh mục', kind: 'id' },
  itemId: { label: 'Món', kind: 'id' },
  variantId: { label: 'Cỡ món', kind: 'id' },
  groupId: { label: 'Nhóm tùy chọn', kind: 'id' },
  modifierId: { label: 'Tùy chọn', kind: 'id' },
  branchId: { label: 'Chi nhánh', kind: 'id' },
  ingredientId: { label: 'Nguyên liệu', kind: 'id' },
  orderId: { label: 'Đơn', kind: 'id' },
  variants: { label: 'Số cỡ' },
  modifiers: { label: 'Số tùy chọn' },
  groups: { label: 'Số nhóm tùy chọn' },
  minSelected: { label: 'Chọn ít nhất' },
  maxSelected: { label: 'Chọn nhiều nhất' },
  position: { label: 'Thứ tự' },
  version: { label: 'Phiên bản' },
  lines: { label: 'Số dòng' },
  quantity: { label: 'Số lượng' },
  added: { label: 'Đơn vị nhập thêm mới' },
  changed: { label: 'Đơn vị nhập đã sửa' },
  activeUnits: { label: 'Đơn vị nhập đang dùng' },
  unitCost: { label: 'Đơn giá', kind: 'vnd' },
  unitPrice: { label: 'Đơn giá', kind: 'vnd' },
  price: { label: 'Giá', kind: 'vnd' },
  effective: { label: 'Giá áp dụng', kind: 'vnd' },
  amount: { label: 'Số tiền', kind: 'vnd' },
  received: { label: 'Khách đưa', kind: 'vnd' },
  change: { label: 'Tiền thối', kind: 'vnd' },
  openingCash: { label: 'Tiền đầu ca', kind: 'vnd' },
  number: { label: 'Số đơn' },
  stockMovements: { label: 'Biến động kho' },
}

/** The recorded words of a unit or an ingredient kind (the server writes enumerations in snake case). */
const WORDS: Record<string, string> = {
  gram: 'g',
  millilitre: 'ml',
  piece: 'cái',
  raw: 'Nguyên liệu thô',
  semi_finished: 'Bán thành phẩm',
}

export interface DetailField {
  label: string
  value: string
}

/** What the identifiers of a page are called now, by identifier (ListOperationalAuditResponse.names). */
export type AuditNames = Readonly<Record<string, string>>

function show(value: unknown, kind: Kind | undefined, names: AuditNames): string {
  if (value === null || value === undefined) return '—'
  if (kind === 'flag' || typeof value === 'boolean') return value === true ? 'Có' : 'Không'
  if (kind === 'vnd' && (typeof value === 'number' || typeof value === 'string')) {
    try {
      return `${formatVnd(BigInt(Math.trunc(Number(value))))} ₫`
    } catch {
      return String(value)
    }
  }
  // An identifier is never shown: its name, or that what it pointed to is not found.
  if (kind === 'id') return (typeof value === 'string' && names[value]) || 'Không tìm thấy'
  if (kind === 'word') return (typeof value === 'string' && WORDS[value]) || 'Khác'
  if (typeof value === 'number') return value.toLocaleString('vi-VN')
  return typeof value === 'string' ? value : '—'
}

/**
 * A record's detail as label and value pairs; a change shows "before → after". Unreadable detail shows nothing, and a
 * field this screen does not know yet is "Thông tin khác".
 */
export function detailFields(json: string, names: AuditNames = {}): DetailField[] {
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
    const label = field?.label ?? 'Thông tin khác'
    // A change; the server leaves out a side that was empty (a branch price set for the first time has no "before").
    if (value && typeof value === 'object' && ('before' in value || 'after' in value)) {
      const change = value as { before?: unknown; after?: unknown }
      return { label, value: `${show(change.before, kind, names)} → ${show(change.after, kind, names)}` }
    }
    return { label, value: show(value, kind, names) }
  })
}

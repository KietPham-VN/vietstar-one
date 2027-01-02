import { formatVnd } from '../../../core/operations/values'
import { auditOptions } from '../../../shared/ui/audit-filters'

/** The actions Operations records (ADR 0015), in the order the filter offers them. */
const OPERATIONS_ACTIONS: readonly { action: string; label: string }[] = [
  { action: 'operations.branch.created', label: 'Tạo chi nhánh' },
  { action: 'operations.branch.updated', label: 'Sửa chi nhánh' },
  { action: 'operations.branch.deactivated', label: 'Ngừng hoạt động chi nhánh' },
  { action: 'operations.branch.reactivated', label: 'Kích hoạt lại chi nhánh' },
  { action: 'operations.table.created', label: 'Tạo bàn' },
  { action: 'operations.table.updated', label: 'Sửa bàn' },
  { action: 'operations.table.status_changed', label: 'Đổi trạng thái bàn' },
  { action: 'operations.menu_category.created', label: 'Tạo danh mục thực đơn' },
  { action: 'operations.menu_category.updated', label: 'Sửa danh mục thực đơn' },
  { action: 'operations.menu_category.status_changed', label: 'Đổi trạng thái danh mục thực đơn' },
  { action: 'operations.menu_item.created', label: 'Tạo món' },
  { action: 'operations.menu_item.updated', label: 'Sửa món' },
  { action: 'operations.menu_item.status_changed', label: 'Đổi trạng thái món' },
  { action: 'operations.menu_item.modifier_groups_set', label: 'Đặt nhóm tùy chọn của món' },
  { action: 'operations.menu_variant.added', label: 'Thêm cỡ món' },
  { action: 'operations.menu_variant.updated', label: 'Sửa cỡ món' },
  { action: 'operations.modifier_group.created', label: 'Tạo nhóm tùy chọn' },
  { action: 'operations.modifier_group.updated', label: 'Sửa nhóm tùy chọn' },
  { action: 'operations.modifier_group.status_changed', label: 'Đổi trạng thái nhóm tùy chọn' },
  { action: 'operations.modifier.added', label: 'Thêm tùy chọn' },
  { action: 'operations.modifier.updated', label: 'Sửa tùy chọn' },
  { action: 'operations.branch_menu.item_listed', label: 'Bán món tại chi nhánh' },
  { action: 'operations.branch_menu.item_unlisted', label: 'Ngừng bán món tại chi nhánh' },
  { action: 'operations.branch_menu.price_set', label: 'Đặt giá riêng của chi nhánh' },
  { action: 'operations.branch_menu.item_sold_out_set', label: 'Đánh dấu món hết hàng' },
  { action: 'operations.branch_menu.modifier_sold_out_set', label: 'Đánh dấu tùy chọn hết hàng' },
  { action: 'operations.ingredient.created', label: 'Tạo nguyên liệu' },
  { action: 'operations.ingredient.updated', label: 'Sửa nguyên liệu' },
  { action: 'operations.ingredient.status_changed', label: 'Đổi trạng thái nguyên liệu' },
  { action: 'operations.ingredient.pack_units_set', label: 'Đặt đơn vị nhập của nguyên liệu' },
  { action: 'operations.recipe.published', label: 'Ban hành công thức' },
  { action: 'operations.recipe.withdrawn', label: 'Thu hồi công thức riêng của chi nhánh' },
  { action: 'operations.stock.received', label: 'Nhập kho' },
  { action: 'operations.stock.coffee_batch_recorded', label: 'Ghi mẻ pha cà phê' },
  { action: 'operations.shift.opened', label: 'Mở ca' },
  { action: 'operations.order.created', label: 'Tạo đơn' },
  { action: 'operations.order_line.added', label: 'Thêm món vào đơn' },
  { action: 'operations.order_line.preparation_started', label: 'Bắt đầu pha chế' },
  { action: 'operations.order_line.prepared', label: 'Pha chế xong' },
  { action: 'operations.order_line.served', label: 'Giao món' },
  { action: 'operations.payment.cash_collected', label: 'Thu tiền mặt' },
]

const ACTION_LABELS = new Map(OPERATIONS_ACTIONS.map((entry) => [entry.action, entry.label]))

/** What the filters offer. */
export const OPERATIONS_AUDIT = auditOptions(
  ACTION_LABELS,
  new Map(
    Object.entries({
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
      'operations.coffee_batch': 'Mẻ pha cà phê',
      'operations.shift': 'Ca',
      'operations.order': 'Đơn',
      'operations.order_line': 'Món trong đơn',
      'operations.payment': 'Khoản thu',
    }),
  ),
  {
    'Chi nhánh và bàn': ['branch', 'table'],
    'Thực đơn': ['menu_category', 'menu_item', 'menu_variant', 'modifier_group', 'modifier'],
    'Bán món tại chi nhánh': ['branch_menu'],
    'Nguyên liệu và công thức': ['ingredient', 'recipe'],
    Kho: ['stock'],
    'Ca, đơn và thu tiền': ['shift', 'order', 'order_line', 'payment'],
  },
)

/** An action's words; one this screen does not know yet is "khác", never its recorded code. */
export function actionLabel(action: string): string {
  return ACTION_LABELS.get(action) ?? 'Hành động khác'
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
  groundsId: { label: 'Cà phê bột', kind: 'id' },
  groundsGrams: { label: 'Bột đã dùng (g)' },
  brewedCoffeeId: { label: 'Cà phê pha', kind: 'id' },
  brewedCoffeeMillilitres: { label: 'Cà phê thu được (ml)' },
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

/** A field, and what a summary makes of it: changes come first, and what is empty or zero is left out. */
interface ReadField extends DetailField {
  readonly weight: 'change' | 'plain' | 'nothing'
}

/** What an object's name is made of: a size is named with its item, a branch with its code. */
const NAME_PARTS: ReadonlySet<string> = new Set(['code', 'name', 'number', 'itemId', 'variantId', 'branchId'])

/** Whether a name or a code says again what `object` ("Cà phê sữa · M") already names. */
function repeats(value: string, object: string): boolean {
  return object !== '' && ` · ${object} · `.includes(` · ${value} · `)
}

/** The fields of a record's detail, without those that only name the `object` the record is about again. */
function readDetail(json: string, names: AuditNames, object: string, objectId: string): ReadField[] {
  if (!json) return []
  let detail: unknown
  try {
    detail = JSON.parse(json)
  } catch {
    return []
  }
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return []
  return Object.entries(detail as Record<string, unknown>).flatMap(([key, value]): ReadField[] => {
    const field = FIELDS[key]
    const kind = field?.kind
    const label = field?.label ?? 'Thông tin khác'
    // A change; the server leaves out a side that was empty (a branch price set for the first time has no "before").
    if (value && typeof value === 'object' && ('before' in value || 'after' in value)) {
      const change = value as { before?: unknown; after?: unknown }
      return [{ label, value: `${show(change.before, kind, names)} → ${show(change.after, kind, names)}`, weight: 'change' }]
    }
    const shown = show(value, kind, names)
    if (typeof value === 'string' && value && (value === objectId || (NAME_PARTS.has(key) && repeats(shown, object)))) return []
    return [{ label, value: shown, weight: value === null || value === 0 ? 'nothing' : 'plain' }]
  })
}

/**
 * A record's detail as label and value pairs; a change shows "before → after". Unreadable detail shows nothing, and a
 * field this screen does not know yet is "Thông tin khác". What only repeats the name of the `object` is left out.
 */
export function detailFields(json: string, names: AuditNames = {}, object = '', objectId = ''): DetailField[] {
  return readDetail(json, names, object, objectId).map(({ label, value }) => ({ label, value }))
}

/** What matters in a record's detail at a glance: what changed, then the rest, without what is empty or zero. */
export function detailSummary(json: string, names: AuditNames = {}, object = '', objectId = ''): DetailField[] {
  const fields = readDetail(json, names, object, objectId)
  return (['change', 'plain'] as const).flatMap((weight) =>
    fields.filter((field) => field.weight === weight).map(({ label, value }) => ({ label, value })),
  )
}

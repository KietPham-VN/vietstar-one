/** A permission code split into its group (`identity.users`) and action (`read`). */
export interface ParsedCode {
  code: string
  group: string
  action: string
}

export function parseCode(code: string): ParsedCode {
  const at = code.lastIndexOf('.')
  return at > 0 ? { code, group: code.slice(0, at), action: code.slice(at + 1) } : { code, group: code, action: code }
}

export interface PermissionMatrix {
  groups: string[]
  actions: string[]
  /** `${group}|${action}` → permission code */
  cells: Map<string, string>
}

/** Builds rows (groups) and columns (actions) from the server catalog, in catalog order. */
export function buildMatrix(codes: readonly string[]): PermissionMatrix {
  const groups: string[] = []
  const actions: string[] = []
  const cells = new Map<string, string>()
  for (const code of codes) {
    const { group, action } = parseCode(code)
    if (!groups.includes(group)) groups.push(group)
    if (!actions.includes(action)) actions.push(action)
    cells.set(`${group}|${action}`, code)
  }
  return { groups, actions, cells }
}

/** The actions every group may have; each gets its own column. */
export const CRUD_ACTIONS: readonly string[] = ['read', 'create', 'update', 'delete']

/** One matrix row: the group's codes and how many of them `selected` holds. */
export interface GroupRow {
  group: string
  codes: string[]
  /** How many of `codes` are selected. */
  held: number
  /** Every action of the group: read, create, update and delete first, then the others. */
  actions: { action: string; code: string }[]
  /** The group's actions outside `CRUD_ACTIONS`, in catalog order. */
  others: { action: string; code: string }[]
  /** The group checkbox: all, none, or some of its codes. */
  state: boolean | 'indeterminate'
}

export function groupRows(matrix: PermissionMatrix, selected: ReadonlySet<string>): GroupRow[] {
  return matrix.groups.map((group) => {
    const codes: string[] = []
    const others: GroupRow['others'] = []
    for (const action of matrix.actions) {
      const code = matrix.cells.get(`${group}|${action}`)
      if (!code) continue
      codes.push(code)
      if (!CRUD_ACTIONS.includes(action)) others.push({ action, code })
    }
    const held = codes.filter((c) => selected.has(c)).length
    let state: GroupRow['state'] = 'indeterminate'
    if (held === 0) state = false
    else if (held === codes.length) state = true
    const crud = CRUD_ACTIONS.flatMap((action) => {
      const code = matrix.cells.get(`${group}|${action}`)
      return code ? [{ action, code }] : []
    })
    return { group, codes, held, actions: [...crud, ...others], others, state }
  })
}

/** `value` with `codes` added (`on`) or removed, in first-seen order. */
export function toggleCodes(value: readonly string[], codes: readonly string[], on: boolean): string[] {
  const next = new Set(value)
  for (const code of codes) {
    if (on) next.add(code)
    else next.delete(code)
  }
  return [...next]
}

const GROUP_LABELS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    'identity.users': 'Người dùng',
    'identity.roles': 'Vai trò',
    'identity.permissions': 'Quyền',
    'identity.sessions': 'Phiên đăng nhập',
    'identity.audit': 'Nhật ký kiểm tra',
    'catalog.products': 'Sản phẩm (website)',
    'catalog.photos': 'Ảnh sản phẩm',
    'catalog.site': 'Thông tin website',
    'catalog.leads': 'Khách để lại số',
    'operations.branches': 'Chi nhánh',
    'operations.tables': 'Bàn',
    'operations.menu': 'Thực đơn',
    'operations.branch_menu': 'Thực đơn chi nhánh',
    'operations.ingredients': 'Nguyên liệu',
    'operations.recipes': 'Công thức',
    'operations.stock': 'Kho',
    'operations.orders': 'Đơn hàng',
    'operations.payments': 'Thanh toán',
    'operations.shifts': 'Ca làm việc',
    'operations.reports': 'Báo cáo',
    'operations.audit': 'Nhật ký vận hành',
  }),
)

const ACTION_LABELS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    read: 'Xem',
    create: 'Tạo',
    update: 'Sửa',
    delete: 'Xóa',
    disable: 'Khóa / mở khóa',
    assign: 'Gán',
    grant: 'Cấp',
    revoke: 'Thu hồi',
    publish: 'Hiển thị / ngừng hiển thị',
    archive: 'Lưu trữ / khôi phục',
    manage: 'Quản lý',
    receive: 'Nhập kho',
    prepare: 'Pha chế',
    collect: 'Thu tiền',
    open: 'Mở ca',
    sales: 'Doanh thu',
  }),
)

/** Vietnamese group label; codes outside the known catalog show their raw group. */
export function groupLabel(group: string): string {
  return GROUP_LABELS.get(group) ?? group
}

export function actionLabel(action: string): string {
  return ACTION_LABELS.get(action) ?? action
}

/** The accessible name of an action's checkbox, `Người dùng: Xem`: the action alone does not say which row it is in. */
export function actionName(group: string, action: string): string {
  return `${groupLabel(group)}: ${actionLabel(action)}`
}

/** The accessible name of a group's checkbox, with how much of the group is selected. */
export function groupName(row: Pick<GroupRow, 'group' | 'codes' | 'held'>): string {
  return `Chọn tất cả quyền của nhóm ${groupLabel(row.group)} (đã chọn ${row.held}/${row.codes.length})`
}

import { GrantSource, ScopeKind, UserStatus } from '@vietstar/api-client/identity'
import { P, type PermissionCode } from './permissions'

// Vietnamese labels for protobuf enum values.

export function userStatusLabel(status: UserStatus) {
  switch (status) {
    case UserStatus.PENDING_ACTIVATION:
      return 'Chờ kích hoạt' as const
    case UserStatus.ACTIVE:
      return 'Đang hoạt động' as const
    case UserStatus.DISABLED:
      return 'Đã vô hiệu hóa' as const
    default:
      return 'Không xác định' as const
  }
}

export function scopeKindLabel(kind: ScopeKind) {
  switch (kind) {
    case ScopeKind.GLOBAL:
      return 'Toàn hệ thống' as const
    case ScopeKind.BRANCH:
      return 'Chi nhánh' as const
    case ScopeKind.WAREHOUSE:
      return 'Kho' as const
    case ScopeKind.RESOURCE:
      return 'Tài nguyên' as const
    default:
      return 'Không xác định' as const
  }
}

export function grantSourceLabel(source: GrantSource) {
  switch (source) {
    case GrantSource.ROLE:
      return 'Vai trò' as const
    case GrantSource.DIRECT:
      return 'Cấp trực tiếp' as const
    default:
      return 'Không xác định' as const
  }
}

/**
 * The name shown for a role. The server names the built-in system role `Administrator` (role names are unique, case
 * ignored, so no custom role can take that name); the staff interface shows it in Vietnamese. Other names are the
 * names staff gave their roles and show as they are.
 */
export function roleNameLabel(name: string): string {
  return name === 'Administrator' ? 'Quản trị viên' : name
}

/** The built-in role's description, in Vietnamese as its name is; other descriptions are what staff wrote. */
export function roleDescriptionLabel(role: { readonly name: string; readonly description: string }): string {
  return role.name === 'Administrator' ? 'Vai trò có sẵn, luôn giữ mọi quyền trên toàn hệ thống.' : role.description
}

/** The users list status filter codes in the address bar. */
export const USER_STATUS_FILTER_KEYS = ['pending', 'active', 'disabled'] as const
export type UserStatusFilter = (typeof USER_STATUS_FILTER_KEYS)[number]

/** The users list status filter codes, mapped to the protobuf enum. */
export const USER_STATUS_FILTERS = {
  pending: UserStatus.PENDING_ACTIVATION,
  active: UserStatus.ACTIVE,
  disabled: UserStatus.DISABLED,
} as const satisfies Record<UserStatusFilter, UserStatus>

/** NG-ZORRO tag colour (themed from the design tokens) of a user status. */
export function userStatusColor(status: UserStatus): 'success' | 'warning' | 'error' | 'default' {
  switch (status) {
    case UserStatus.ACTIVE:
      return 'success'
    case UserStatus.PENDING_ACTIVATION:
      return 'warning'
    case UserStatus.DISABLED:
      return 'error'
    default:
      return 'default'
  }
}

/** What each permission allows, in Vietnamese. The code stays the value sent to the server. */
const PERMISSION_LABELS: Readonly<Record<PermissionCode, string>> = {
  [P.usersRead]: 'Xem tài khoản người dùng',
  [P.usersCreate]: 'Tạo tài khoản người dùng',
  [P.usersUpdate]: 'Sửa hồ sơ và email người dùng',
  [P.usersDisable]: 'Vô hiệu hóa và kích hoạt lại tài khoản',
  [P.rolesRead]: 'Xem vai trò và việc gán vai trò',
  [P.rolesCreate]: 'Tạo vai trò',
  [P.rolesUpdate]: 'Sửa vai trò và quyền của vai trò',
  [P.rolesDelete]: 'Xóa vai trò chưa được gán',
  [P.rolesAssign]: 'Gán và gỡ vai trò của người dùng',
  [P.permissionsRead]: 'Xem danh mục quyền và quyền đã cấp',
  [P.permissionsGrant]: 'Cấp quyền trực tiếp cho người dùng',
  [P.permissionsRevoke]: 'Thu hồi quyền cấp trực tiếp',
  [P.sessionsRevoke]: 'Đăng xuất phiên của người dùng khác',
  [P.auditRead]: 'Xem nhật ký bảo mật',
  [P.productsRead]: 'Xem sản phẩm, kể cả bản nháp và đã lưu trữ',
  [P.productsCreate]: 'Tạo sản phẩm',
  [P.productsUpdate]: 'Sửa thông tin sản phẩm',
  [P.productsPublish]: 'Đăng và gỡ sản phẩm khỏi website',
  [P.productsArchive]: 'Lưu trữ và khôi phục sản phẩm',
  [P.photosManage]: 'Quản lý ảnh sản phẩm',
  [P.siteUpdate]: 'Sửa thông tin liên hệ trên website',
  [P.leadsRead]: 'Xem khách để lại số trên website',
  [P.leadsManage]: 'Đánh dấu Zalo và đã liên hệ cho khách để lại số',
  [P.leadsDelete]: 'Xóa thông tin khách để lại số theo yêu cầu',
  [P.branchesRead]: 'Xem chi nhánh',
  [P.branchesManage]: 'Tạo và quản lý chi nhánh',
  [P.tablesManage]: 'Quản lý bàn của chi nhánh',
  [P.menuRead]: 'Xem thực đơn chung và thực đơn chi nhánh',
  [P.menuManage]: 'Quản lý danh mục, món, cỡ, giá mặc định và tùy chọn',
  [P.branchMenuManage]: 'Quản lý thực đơn, giá và món hết của chi nhánh',
  [P.ingredientsRead]: 'Xem nguyên liệu',
  [P.ingredientsManage]: 'Quản lý danh sách nguyên liệu',
  [P.recipesRead]: 'Xem công thức',
  [P.recipesManage]: 'Ban hành công thức của công ty hoặc của chi nhánh',
  [P.stockRead]: 'Xem tồn kho và lịch sử kho',
  [P.stockReceive]: 'Ghi nhận nhập kho',
  [P.ordersRead]: 'Xem đơn hàng',
  [P.ordersCreate]: 'Tạo đơn và thêm món',
  [P.ordersPrepare]: 'Pha chế và giao món (trừ nguyên liệu)',
  [P.paymentsCollect]: 'Thu tiền',
  [P.shiftsRead]: 'Xem ca và két tiền',
  [P.shiftsOpen]: 'Mở ca',
  [P.reportsSales]: 'Xem doanh thu và số thu trong ngày',
  [P.operationsAuditRead]: 'Xem nhật ký vận hành',
}

/** The Vietnamese name of a permission; a code the application does not know is shown as is. */
export function permissionLabel(code: string): string {
  return Object.hasOwn(PERMISSION_LABELS, code) ? PERMISSION_LABELS[code as PermissionCode] : code
}

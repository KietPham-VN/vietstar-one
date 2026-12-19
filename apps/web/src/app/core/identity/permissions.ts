import { type EffectivePermission, ScopeKind } from '@vietstar/api-client/identity'

export const P = {
  usersRead: 'identity.users.read',
  usersCreate: 'identity.users.create',
  usersUpdate: 'identity.users.update',
  usersDisable: 'identity.users.disable',
  rolesRead: 'identity.roles.read',
  rolesCreate: 'identity.roles.create',
  rolesUpdate: 'identity.roles.update',
  rolesDelete: 'identity.roles.delete',
  rolesAssign: 'identity.roles.assign',
  permissionsRead: 'identity.permissions.read',
  permissionsGrant: 'identity.permissions.grant',
  permissionsRevoke: 'identity.permissions.revoke',
  sessionsRevoke: 'identity.sessions.revoke',
  auditRead: 'identity.audit.read',
  productsRead: 'catalog.products.read',
  productsCreate: 'catalog.products.create',
  productsUpdate: 'catalog.products.update',
  productsPublish: 'catalog.products.publish',
  productsArchive: 'catalog.products.archive',
  photosManage: 'catalog.photos.manage',
  siteUpdate: 'catalog.site.update',
  branchesRead: 'operations.branches.read',
  branchesManage: 'operations.branches.manage',
  menuRead: 'operations.menu.read',
  menuManage: 'operations.menu.manage',
  branchMenuManage: 'operations.branch_menu.manage',
  ingredientsRead: 'operations.ingredients.read',
  ingredientsManage: 'operations.ingredients.manage',
  recipesRead: 'operations.recipes.read',
  recipesManage: 'operations.recipes.manage',
  stockRead: 'operations.stock.read',
  stockReceive: 'operations.stock.receive',
  ordersRead: 'operations.orders.read',
  ordersCreate: 'operations.orders.create',
  ordersPrepare: 'operations.orders.prepare',
  paymentsCollect: 'operations.payments.collect',
  shiftsRead: 'operations.shifts.read',
  shiftsOpen: 'operations.shifts.open',
  reportsSales: 'operations.reports.sales',
} as const

export type PermissionCode = (typeof P)[keyof typeof P]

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
  [P.branchesRead]: 'Xem chi nhánh',
  [P.branchesManage]: 'Tạo và quản lý chi nhánh',
  [P.menuRead]: 'Xem thực đơn chung và thực đơn chi nhánh',
  [P.menuManage]: 'Quản lý danh mục, món, cỡ và giá mặc định',
  [P.branchMenuManage]: 'Đưa món lên thực đơn chi nhánh',
  [P.ingredientsRead]: 'Xem nguyên liệu',
  [P.ingredientsManage]: 'Quản lý danh sách nguyên liệu',
  [P.recipesRead]: 'Xem công thức',
  [P.recipesManage]: 'Ban hành công thức',
  [P.stockRead]: 'Xem tồn kho và lịch sử kho',
  [P.stockReceive]: 'Ghi nhận nhập kho',
  [P.ordersRead]: 'Xem đơn hàng',
  [P.ordersCreate]: 'Tạo đơn và thêm món',
  [P.ordersPrepare]: 'Pha chế và giao món (trừ nguyên liệu)',
  [P.paymentsCollect]: 'Thu tiền',
  [P.shiftsRead]: 'Xem ca và két tiền',
  [P.shiftsOpen]: 'Mở ca',
  [P.reportsSales]: 'Xem doanh thu và số thu trong ngày',
}

/** The Vietnamese name of a permission; a code the application does not know is shown as is. */
export function permissionLabel(code: string): string {
  return Object.hasOwn(PERMISSION_LABELS, code) ? PERMISSION_LABELS[code as PermissionCode] : code
}

/**
 * UX-only check: the server enforces authorization on every call. A permission
 * counts as held when any effective grant has the code with a global scope.
 */
export function hasGlobalPermission(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)
}

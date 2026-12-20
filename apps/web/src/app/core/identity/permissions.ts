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
  leadsRead: 'catalog.leads.read',
  leadsManage: 'catalog.leads.manage',
  leadsDelete: 'catalog.leads.delete',
  branchesRead: 'operations.branches.read',
  branchesManage: 'operations.branches.manage',
  tablesManage: 'operations.tables.manage',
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
  operationsAuditRead: 'operations.audit.read',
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

/**
 * UX-only check: the server enforces authorization on every call. A permission
 * counts as held when any effective grant has the code with a global scope.
 */
export function hasGlobalPermission(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)
}

/**
 * The operations permissions a branch grant may carry (ADR 0014): `operations.*` except the three the server checks
 * company-wide only. Every other code counts only at Global here, as on the server. Recipes became branchable in 06.3:
 * a branch grant manages that branch's own recipes.
 */
const COMPANY_ONLY: ReadonlySet<string> = new Set([P.branchesManage, P.menuManage, P.ingredientsManage])

/** Whether a grant of the code may name a branch (the server's branch registry decides the same). */
export function branchable(code: string): boolean {
  return code.startsWith('operations.') && !COMPANY_ONLY.has(code)
}

/** Whether a grant of `code` at this scope counts at `branchId` (any branch when omitted). */
function counts(grant: EffectivePermission, code: string, branchId?: string): boolean {
  if (grant.code !== code) return false
  if (grant.scope?.kind === ScopeKind.GLOBAL) return true
  return (
    branchable(code) &&
    grant.scope?.kind === ScopeKind.BRANCH &&
    !!grant.scope.resourceId &&
    (branchId === undefined || grant.scope.resourceId === branchId)
  )
}

/**
 * Whether the permission is held at Global or at one branch or more: what opens a page or a navigation item. The page
 * then works at a branch where it is held (`holdsAt`). UX only.
 */
export function holdsSomewhere(permissions: readonly EffectivePermission[], code: PermissionCode): boolean {
  return permissions.some((p) => counts(p, code))
}

/** Whether the permission is held at `branchId`: a Global grant, or a grant at that branch. UX only. */
export function holdsAt(permissions: readonly EffectivePermission[], code: PermissionCode, branchId: string): boolean {
  return permissions.some((p) => counts(p, code, branchId))
}

/** Where the permission is held: every branch (a Global grant), or the identifiers of the branches named by grants. */
export type BranchReach = 'all' | ReadonlySet<string>

// eslint-disable-next-line sonarjs/function-return-type -- BranchReach is a deliberate union: 'all' for a Global grant, else the branch ids
export function branchesWith(permissions: readonly EffectivePermission[], code: PermissionCode): BranchReach {
  if (permissions.some((p) => p.code === code && p.scope?.kind === ScopeKind.GLOBAL)) return 'all'
  return new Set(permissions.filter((p) => counts(p, code) && p.scope?.kind === ScopeKind.BRANCH).map((p) => p.scope?.resourceId ?? ''))
}

/** Whether a reach includes a branch. */
export function reaches(reach: BranchReach, branchId: string): boolean {
  return reach === 'all' || reach.has(branchId)
}

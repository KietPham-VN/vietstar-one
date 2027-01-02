import {
  LucideBookOpenText,
  LucideBoxes,
  LucideChartColumn,
  LucideContact,
  LucideCupSoda,
  LucideFileText,
  LucideGlobe,
  LucideLayoutDashboard,
  LucideMonitorSmartphone,
  LucidePackage,
  LucidePhoneIncoming,
  LucideRotateCcwClock,
  LucideShieldCheck,
  LucideShoppingCart,
  LucideStore,
  LucideUserRound,
  LucideUsers,
  LucideWheat,
  type LucideIcon,
} from '@lucide/angular'
import { P, type PermissionCode } from '../../core/identity/permissions'
import { canOpenStaffPath } from '../../core/routing/staff-routes'

// Staff destinations in one table: the sidebar, the account menu, the quick
// search, the dashboard links and the breadcrumbs all read it. Only the lazily loaded
// shell imports it, never the public website.

export interface Destination {
  to: string
  label: string
  icon: LucideIcon
  /** Shown only with this permission (UX only; the server authorizes every call). */
  permission?: PermissionCode
  /** The dashboard's one-line description; destinations without one are not on the dashboard. */
  hint?: string
}

const dashboard: Destination = { to: '/dashboard', label: 'Tổng quan', icon: LucideLayoutDashboard }
const profile = { to: '/profile', label: 'Hồ sơ của tôi', icon: LucideUserRound, hint: 'Thông tin cá nhân và đổi mật khẩu.' }
const sessions = {
  to: '/sessions',
  label: 'Phiên đăng nhập',
  icon: LucideMonitorSmartphone,
  hint: 'Thiết bị đang đăng nhập bằng tài khoản của bạn.',
}
const products = {
  to: '/admin/products',
  label: 'Sản phẩm',
  icon: LucidePackage,
  permission: P.productsRead,
  hint: 'Sản phẩm và ảnh hiển thị trên website',
}
const site: Destination = { to: '/admin/site', label: 'Thông tin liên hệ', icon: LucideContact, permission: P.siteUpdate }
const leads = {
  to: '/admin/leads',
  label: 'Khách để lại số',
  icon: LucidePhoneIncoming,
  permission: P.leadsRead,
  hint: 'Khách để lại số trên website: kiểm tra Zalo và gọi lại.',
}
const website: Destination = { to: '/', label: 'Xem website', icon: LucideGlobe }
const users = {
  to: '/admin/users',
  label: 'Người dùng',
  icon: LucideUsers,
  permission: P.usersRead,
  hint: 'Tạo, khóa và quản lý tài khoản nhân sự.',
}
const roles = {
  to: '/admin/roles',
  label: 'Vai trò & phân quyền',
  icon: LucideShieldCheck,
  permission: P.rolesRead,
  hint: 'Nhóm quyền và ma trận phân quyền.',
}
const audit = {
  to: '/admin/audit',
  label: 'Nhật ký kiểm tra',
  icon: LucideRotateCcwClock,
  permission: P.auditRead,
  hint: 'Sự kiện bảo mật đã ghi nhận.',
}

const pos = {
  to: '/pos',
  label: 'Bán hàng & pha chế',
  icon: LucideShoppingCart,
  permission: P.ordersRead,
  hint: 'Quầy POS của chi nhánh: mở ca, bán hàng, thu tiền mặt và pha chế.',
}
const figures = {
  to: '/operations/figures',
  label: 'Doanh thu trong ngày',
  icon: LucideChartColumn,
  permission: P.reportsSales,
  hint: 'Doanh thu, số thu và két tiền của một ngày.',
}
const stock = {
  to: '/operations/stock',
  label: 'Tồn kho',
  icon: LucideBoxes,
  permission: P.stockRead,
  hint: 'Tồn kho, nhập kho và lịch sử kho của chi nhánh.',
}
const operationsAudit = {
  to: '/operations/audit',
  label: 'Nhật ký vận hành',
  icon: LucideFileText,
  permission: P.operationsAuditRead,
  hint: 'Ai đã thay đổi gì tại chi nhánh nào.',
}
const branches = {
  to: '/operations/branches',
  label: 'Chi nhánh',
  icon: LucideStore,
  permission: P.branchesRead,
  hint: 'Chi nhánh và thực đơn tại chi nhánh.',
}
const menu = { to: '/operations/menu', label: 'Thực đơn', icon: LucideCupSoda, permission: P.menuRead, hint: 'Danh mục, món, cỡ và giá.' }
const ingredients = {
  to: '/operations/ingredients',
  label: 'Nguyên liệu',
  icon: LucideWheat,
  permission: P.ingredientsRead,
  hint: 'Nguyên liệu và đơn vị tính.',
}
const recipes = {
  to: '/operations/recipes',
  label: 'Công thức',
  icon: LucideBookOpenText,
  permission: P.recipesRead,
  hint: 'Định lượng nguyên liệu của từng cỡ món.',
}

/** Sidebar sections in order; a section whose items are all hidden is left out. The dashboard stands alone, without a title. */
export const NAV_SECTIONS: readonly { title?: string; items: readonly Destination[] }[] = [
  { items: [dashboard] },
  { title: 'Bán hàng & vận hành', items: [pos, figures, stock, operationsAudit] },
  { title: 'Thiết lập cửa hàng', items: [branches, menu, ingredients, recipes] },
  { title: 'Website & sản phẩm', items: [products, leads, site] },
  { title: 'Quản trị truy cập', items: [users, roles, audit] },
]

/** The account menu, for everyone: what is not work of a role stays out of the sidebar. The quick search finds these too. */
export const ACCOUNT_LINKS: readonly Destination[] = [profile, sessions, website]

/** Dashboard quick links, busiest first. */
export const DASHBOARD_LINKS: readonly (Destination & { hint: string })[] = [
  pos,
  figures,
  stock,
  operationsAudit,
  branches,
  menu,
  ingredients,
  recipes,
  products,
  leads,
  users,
  roles,
  audit,
  sessions,
  profile,
]

/** Quick-search actions that start a creation flow. */
export const QUICK_ACTIONS: readonly { id: string; to: string; label: string; permission: PermissionCode }[] = [
  { id: 'new-user', to: '/admin/users/new', label: 'Thêm người dùng', permission: P.usersCreate },
  { id: 'new-product', to: '/admin/products/new', label: 'Thêm sản phẩm', permission: P.productsCreate },
  { id: 'new-role', to: '/admin/roles/new', label: 'Thêm vai trò', permission: P.rolesCreate },
  { id: 'receive-stock', to: '/operations/stock/receive', label: 'Nhập kho', permission: P.stockReceive },
  { id: 'new-menu-item', to: '/operations/menu/items/new', label: 'Thêm món', permission: P.menuManage },
  { id: 'new-branch', to: '/operations/branches/new', label: 'Thêm chi nhánh', permission: P.branchesManage },
]

/** The items the user may open: their own permission, and everything the page behind them needs. */
export function visible<T extends { to?: string; permission?: PermissionCode }>(
  items: readonly T[],
  can: (code: PermissionCode) => boolean,
): T[] {
  return items.filter((item) => (!item.permission || can(item.permission)) && (item.to === undefined || canOpenStaffPath(item.to, can)))
}

export interface Crumb {
  label: string
  /** The page above; the last crumb, the page itself, has none. */
  to?: string
}

const HOME: Crumb = { label: dashboard.label, to: dashboard.to }

/**
 * A list and the pages below it, by the rest of their path (`:id` stands for a record). What names a page that shows a
 * record holds until the record's own name is known.
 */
interface Section {
  to: string
  label: string
  pages?: Readonly<Record<string, string>>
}

const SECTIONS: readonly Section[] = [
  { ...users, pages: { new: 'Thêm người dùng', ':id': 'Chi tiết người dùng' } },
  { ...roles, pages: { new: 'Thêm vai trò', ':id': 'Chi tiết vai trò' } },
  { ...products, pages: { new: 'Thêm sản phẩm', ':id': 'Chi tiết sản phẩm' } },
  { ...branches, pages: { new: 'Thêm chi nhánh', ':id': 'Chi tiết chi nhánh', ':id/menu': 'Thực đơn chi nhánh' } },
  {
    ...menu,
    pages: {
      'items/new': 'Thêm món',
      'items/:id': 'Chi tiết món',
      'modifier-groups/new': 'Thêm nhóm tùy chọn',
      'modifier-groups/:id': 'Chi tiết nhóm tùy chọn',
    },
  },
  { ...recipes, pages: { ':id': 'Công thức của cỡ món', 'modifiers/:id': 'Công thức của tùy chọn' } },
  { ...stock, pages: { receive: 'Nhập kho', 'coffee-batch': 'Ghi mẻ pha cà phê' } },
  ...[profile, sessions, leads, site, audit, operationsAudit, ingredients, figures],
]

/** Whether `rest`, the path below a section, is a page written as `pattern`. */
function isPage(pattern: string, rest: readonly string[]): boolean {
  const parts = pattern.split('/')
  return parts.length === rest.length && parts.every((part, index) => part === ':id' || part === rest[index])
}

/**
 * The breadcrumb trail of a staff path: every level once, the page itself last. `record` is the name of the record on
 * the page, once it is known.
 */
export function breadcrumbTrail(pathname: string, record?: string): Crumb[] {
  if (pathname === dashboard.to) return [{ label: dashboard.label }]
  const section = SECTIONS.find(({ to }) => pathname === to || pathname.startsWith(`${to}/`))
  if (pathname === section?.to) return [HOME, { label: section.label }]
  const rest = section ? pathname.slice(section.to.length + 1).split('/') : []
  const page = Object.entries(section?.pages ?? {}).find(([pattern]) => isPage(pattern, rest))
  if (!section || !page) return [HOME, { label: 'Không tìm thấy trang' }]
  const [pattern, label] = page
  const trail: Crumb[] = [HOME, { label: section.label, to: section.to }]
  // A page of a branch: the branch, by the code its address holds, is a level of its own.
  if (pattern === ':id/menu') trail.push(branchCrumb(section.to, rest[0]))
  return [...trail, { label: pattern.endsWith(':id') ? (record ?? label) : label }]
}

const branchCrumb = (branches: string, segment = ''): Crumb => ({
  label: `Chi nhánh ${decodeURIComponent(segment)}`,
  to: `${branches}/${segment}`,
})

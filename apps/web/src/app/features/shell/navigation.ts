import {
  LucideBookOpenText,
  LucideBoxes,
  LucideChartColumn,
  LucideContact,
  LucidePhoneIncoming,
  LucideCupSoda,
  LucideShoppingCart,
  LucideStore,
  LucideWheat,
  LucideGlobe,
  LucideRotateCcwClock,
  type LucideIcon,
  LucideLayoutDashboard,
  LucideMonitorSmartphone,
  LucidePackage,
  LucideShieldCheck,
  LucideUserRound,
  LucideUsers,
} from '@lucide/angular'
import { P, type PermissionCode } from '../../core/identity/permissions'
import { canOpenStaffPath } from '../../core/routing/staff-routes'

// Staff destinations in one table: the sidebar, the quick search, the
// dashboard links and the breadcrumbs all read it. Only the lazily loaded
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
  icon: LucideRotateCcwClock,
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

/** Sidebar sections in order; a section whose items are all hidden is left out. */
export const NAV_SECTIONS: readonly { title: string; items: readonly Destination[] }[] = [
  { title: 'Không gian làm việc', items: [dashboard, profile, sessions] },
  { title: 'Bán hàng & vận hành', items: [pos, figures, stock, operationsAudit] },
  { title: 'Thiết lập cửa hàng', items: [branches, menu, ingredients, recipes] },
  { title: 'Website & sản phẩm', items: [products, leads, site, website] },
  { title: 'Quản trị truy cập (IAM)', items: [users, roles, audit] },
]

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
  /** The section a detail page belongs to; the last crumb has none. */
  to?: string
}

const HOME: Crumb = { label: 'Trang chủ', to: '/dashboard' }
const PAGES: Readonly<Record<string, string>> = {
  '/profile': 'Hồ sơ của tôi',
  '/sessions': 'Phiên đăng nhập',
  '/admin/audit': 'Nhật ký kiểm tra',
  '/admin/site': 'Thông tin liên hệ',
  '/admin/leads': 'Khách để lại số',
  '/operations/ingredients': 'Nguyên liệu',
  '/operations/figures': 'Doanh thu trong ngày',
  '/operations/audit': 'Nhật ký vận hành',
}
/** A section's list page, its create page and its detail pages; `details` names detail pages under a sub-path. */
interface Section {
  to: string
  label: string
  create: string
  detail: string
  createPath?: string
  details?: Readonly<Record<string, string>>
}

const SECTIONS: readonly Section[] = [
  { to: '/admin/users', label: 'Người dùng', create: 'Thêm người dùng', detail: 'Chi tiết người dùng' },
  { to: '/admin/roles', label: 'Vai trò & phân quyền', create: 'Thêm vai trò', detail: 'Ma trận phân quyền' },
  { to: '/admin/products', label: 'Sản phẩm', create: 'Thêm sản phẩm', detail: 'Thông tin' },
  { to: '/operations/branches', label: 'Chi nhánh', create: 'Thêm chi nhánh', detail: 'Chi tiết chi nhánh' },
  { to: '/operations/menu', label: 'Thực đơn', create: 'Thêm món', detail: 'Thực đơn', createPath: '/operations/menu/items/new' },
  {
    to: '/operations/recipes',
    label: 'Công thức',
    create: 'Công thức',
    detail: 'Công thức của cỡ món',
    details: { '/operations/recipes/modifiers/': 'Công thức của tùy chọn' },
  },
  { to: '/operations/stock', label: 'Tồn kho', create: 'Nhập kho', detail: 'Tồn kho', createPath: '/operations/stock/receive' },
]

/** The breadcrumb trail for a staff path; create and detail pages show their section. */
export function breadcrumbTrail(pathname: string): Crumb[] {
  if (pathname === '/dashboard') return [{ label: 'Tổng quan' }]
  const page = PAGES[pathname]
  if (page) return [HOME, { label: page }]
  for (const section of SECTIONS) {
    if (pathname === section.to) return [HOME, { label: section.label }]
    const parent: Crumb = { label: section.label, to: section.to }
    if (pathname === (section.createPath ?? `${section.to}/new`)) return [HOME, parent, { label: section.create }]
    if (!pathname.startsWith(`${section.to}/`)) continue
    const sub = Object.entries(section.details ?? {}).find(([prefix]) => pathname.startsWith(prefix))
    return [HOME, parent, { label: sub?.[1] ?? section.detail }]
  }
  return [HOME]
}

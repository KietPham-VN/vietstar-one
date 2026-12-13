import {
  Contact,
  Globe,
  History,
  LayoutDashboard,
  type LucideIcon,
  MonitorSmartphone,
  Package,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react'
import { P, type PermissionCode } from '../../lib/permissions'

// Staff destinations in one table: the sidebar, the command palette, the
// dashboard links and the breadcrumbs all read it. It imports Lucide icons,
// so only the lazily loaded shell and staff pages import it, never the
// router or the public website.

export type NavTo =
  | '/'
  | '/dashboard'
  | '/profile'
  | '/sessions'
  | '/admin/users'
  | '/admin/roles'
  | '/admin/audit'
  | '/admin/products'
  | '/admin/site'

export interface Destination {
  to: NavTo
  label: string
  icon: LucideIcon
  /** Shown only with this permission (UX only; the server authorizes every call). */
  permission?: PermissionCode
  /** The dashboard's one-line description; destinations without one are not on the dashboard. */
  hint?: string
}

const dashboard = { to: '/dashboard', label: 'Tổng quan', icon: LayoutDashboard } satisfies Destination
const profile = {
  to: '/profile',
  label: 'Hồ sơ của tôi',
  icon: UserRound,
  hint: 'Thông tin cá nhân và đổi mật khẩu.',
} satisfies Destination
const sessions = {
  to: '/sessions',
  label: 'Phiên đăng nhập',
  icon: MonitorSmartphone,
  hint: 'Thiết bị đang đăng nhập bằng tài khoản của bạn.',
} satisfies Destination
const products = {
  to: '/admin/products',
  label: 'Sản phẩm',
  icon: Package,
  permission: P.productsRead,
  hint: 'Sản phẩm và ảnh hiển thị trên website',
} satisfies Destination
const site = { to: '/admin/site', label: 'Thông tin liên hệ', icon: Contact, permission: P.siteUpdate } satisfies Destination
const website = { to: '/', label: 'Xem website', icon: Globe } satisfies Destination
const users = {
  to: '/admin/users',
  label: 'Người dùng',
  icon: Users,
  permission: P.usersRead,
  hint: 'Tạo, khóa và quản lý tài khoản nhân sự.',
} satisfies Destination
const roles = {
  to: '/admin/roles',
  label: 'Vai trò & phân quyền',
  icon: ShieldCheck,
  permission: P.rolesRead,
  hint: 'Nhóm quyền và ma trận phân quyền.',
} satisfies Destination
const audit = {
  to: '/admin/audit',
  label: 'Nhật ký kiểm tra',
  icon: History,
  permission: P.auditRead,
  hint: 'Sự kiện bảo mật đã ghi nhận.',
} satisfies Destination

/** Sidebar sections in order; a section whose items are all hidden is left out. */
export const NAV_SECTIONS: readonly { title: string; items: readonly Destination[] }[] = [
  { title: 'Không gian làm việc', items: [dashboard, profile, sessions] },
  { title: 'Website & sản phẩm', items: [products, site, website] },
  { title: 'Quản trị truy cập (IAM)', items: [users, roles, audit] },
]

/** Dashboard quick links, busiest first. */
export const DASHBOARD_LINKS: readonly (Destination & { hint: string })[] = [products, users, roles, audit, sessions, profile]

/** Command palette actions that start a creation flow. */
export const QUICK_ACTIONS: readonly {
  id: string
  to: '/admin/users/new' | '/admin/products/new' | '/admin/roles/new'
  label: string
  permission: PermissionCode
}[] = [
  { id: 'new-user', to: '/admin/users/new', label: 'Thêm người dùng', permission: P.usersCreate },
  { id: 'new-product', to: '/admin/products/new', label: 'Thêm sản phẩm', permission: P.productsCreate },
  { id: 'new-role', to: '/admin/roles/new', label: 'Thêm vai trò', permission: P.rolesCreate },
]

export function visible<T extends { permission?: PermissionCode }>(items: readonly T[], can: (code: PermissionCode) => boolean): T[] {
  return items.filter((item) => !item.permission || can(item.permission))
}

export interface Crumb {
  label: string
  /** The section a detail page belongs to; the last crumb has none. */
  to?: '/dashboard' | '/admin/users' | '/admin/roles' | '/admin/products'
}

const HOME: Crumb = { label: 'Trang chủ', to: '/dashboard' }
const PAGES: Partial<Record<string, string>> = {
  '/profile': 'Hồ sơ của tôi',
  '/sessions': 'Phiên đăng nhập',
  '/admin/audit': 'Nhật ký kiểm tra',
  '/admin/site': 'Thông tin liên hệ',
}
const SECTIONS: readonly { to: NonNullable<Crumb['to']>; label: string; create: string; detail: string }[] = [
  { to: '/admin/users', label: 'Người dùng', create: 'Thêm người dùng', detail: 'Chi tiết người dùng' },
  { to: '/admin/roles', label: 'Vai trò & phân quyền', create: 'Thêm vai trò', detail: 'Ma trận phân quyền' },
  { to: '/admin/products', label: 'Sản phẩm', create: 'Thêm sản phẩm', detail: 'Thông tin' },
]

/** The breadcrumb trail for a staff path; create and detail pages show their section. */
export function breadcrumbTrail(pathname: string): Crumb[] {
  if (pathname === '/dashboard') return [{ label: 'Tổng quan' }]
  const page = PAGES[pathname]
  if (page) return [HOME, { label: page }]
  for (const section of SECTIONS) {
    if (pathname === section.to) return [HOME, { label: section.label }]
    const parent: Crumb = { label: section.label, to: section.to }
    if (pathname === `${section.to}/new`) return [HOME, parent, { label: section.create }]
    if (pathname.startsWith(`${section.to}/`)) return [HOME, parent, { label: section.detail }]
  }
  return [HOME]
}

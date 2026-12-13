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

type NavLabel =
  | 'nav.dashboard'
  | 'nav.profile'
  | 'nav.sessions'
  | 'nav.users'
  | 'nav.roles'
  | 'nav.audit'
  | 'catalog.nav.products'
  | 'catalog.nav.site'
  | 'catalog.nav.viewWebsite'
type SectionTitle = 'ui.shell.sectionWorkspace' | 'catalog.nav.section' | 'nav.administration'
type DashboardHint =
  | 'ui.dashboard.productsHint'
  | 'ui.dashboard.usersHint'
  | 'ui.dashboard.rolesHint'
  | 'ui.dashboard.auditHint'
  | 'ui.dashboard.sessionsHint'
  | 'ui.dashboard.profileHint'
type ActionLabel = 'users.new' | 'catalog.list.new' | 'roles.new'
type CrumbLabel =
  | NavLabel
  | 'ui.shell.home'
  | 'users.create.title'
  | 'users.detail.title'
  | 'roles.editor.createTitle'
  | 'ui.roles.matrix'
  | 'catalog.create.title'
  | 'catalog.editor.tabDetails'

export type NavTo = '/' | '/dashboard' | '/profile' | '/sessions' | '/admin/users' | '/admin/roles' | '/admin/audit' | '/admin/products' | '/admin/site'

export interface Destination {
  to: NavTo
  label: NavLabel
  icon: LucideIcon
  /** Shown only with this permission (UX only; the server authorizes every call). */
  permission?: PermissionCode
  /** The dashboard's one-line description; destinations without one are not on the dashboard. */
  hint?: DashboardHint
}

const dashboard = { to: '/dashboard', label: 'nav.dashboard', icon: LayoutDashboard } satisfies Destination
const profile = { to: '/profile', label: 'nav.profile', icon: UserRound, hint: 'ui.dashboard.profileHint' } satisfies Destination
const sessions = { to: '/sessions', label: 'nav.sessions', icon: MonitorSmartphone, hint: 'ui.dashboard.sessionsHint' } satisfies Destination
const products = {
  to: '/admin/products',
  label: 'catalog.nav.products',
  icon: Package,
  permission: P.productsRead,
  hint: 'ui.dashboard.productsHint',
} satisfies Destination
const site = { to: '/admin/site', label: 'catalog.nav.site', icon: Contact, permission: P.siteUpdate } satisfies Destination
const website = { to: '/', label: 'catalog.nav.viewWebsite', icon: Globe } satisfies Destination
const users = { to: '/admin/users', label: 'nav.users', icon: Users, permission: P.usersRead, hint: 'ui.dashboard.usersHint' } satisfies Destination
const roles = { to: '/admin/roles', label: 'nav.roles', icon: ShieldCheck, permission: P.rolesRead, hint: 'ui.dashboard.rolesHint' } satisfies Destination
const audit = { to: '/admin/audit', label: 'nav.audit', icon: History, permission: P.auditRead, hint: 'ui.dashboard.auditHint' } satisfies Destination

/** Sidebar sections in order; a section whose items are all hidden is left out. */
export const NAV_SECTIONS: readonly { title: SectionTitle; items: readonly Destination[] }[] = [
  { title: 'ui.shell.sectionWorkspace', items: [dashboard, profile, sessions] },
  { title: 'catalog.nav.section', items: [products, site, website] },
  { title: 'nav.administration', items: [users, roles, audit] },
]

/** Dashboard quick links, busiest first. */
export const DASHBOARD_LINKS: readonly (Destination & { hint: DashboardHint })[] = [products, users, roles, audit, sessions, profile]

/** Command palette actions that start a creation flow. */
export const QUICK_ACTIONS: readonly { id: string; to: '/admin/users/new' | '/admin/products/new' | '/admin/roles/new'; label: ActionLabel; permission: PermissionCode }[] = [
  { id: 'new-user', to: '/admin/users/new', label: 'users.new', permission: P.usersCreate },
  { id: 'new-product', to: '/admin/products/new', label: 'catalog.list.new', permission: P.productsCreate },
  { id: 'new-role', to: '/admin/roles/new', label: 'roles.new', permission: P.rolesCreate },
]

export function visible<T extends { permission?: PermissionCode }>(items: readonly T[], can: (code: PermissionCode) => boolean): T[] {
  return items.filter((item) => !item.permission || can(item.permission))
}

export interface Crumb {
  label: CrumbLabel
  /** The section a detail page belongs to; the last crumb has none. */
  to?: '/dashboard' | '/admin/users' | '/admin/roles' | '/admin/products'
}

const HOME: Crumb = { label: 'ui.shell.home', to: '/dashboard' }
const PAGES: Partial<Record<string, NavLabel>> = {
  '/profile': 'nav.profile',
  '/sessions': 'nav.sessions',
  '/admin/audit': 'nav.audit',
  '/admin/site': 'catalog.nav.site',
}
const SECTIONS: readonly { to: NonNullable<Crumb['to']>; label: NavLabel; create: CrumbLabel; detail: CrumbLabel }[] = [
  { to: '/admin/users', label: 'nav.users', create: 'users.create.title', detail: 'users.detail.title' },
  { to: '/admin/roles', label: 'nav.roles', create: 'roles.editor.createTitle', detail: 'ui.roles.matrix' },
  { to: '/admin/products', label: 'catalog.nav.products', create: 'catalog.create.title', detail: 'catalog.editor.tabDetails' },
]

/** The breadcrumb trail for a staff path; create and detail pages show their section. */
export function breadcrumbTrail(pathname: string): Crumb[] {
  if (pathname === '/dashboard') return [{ label: 'nav.dashboard' }]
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

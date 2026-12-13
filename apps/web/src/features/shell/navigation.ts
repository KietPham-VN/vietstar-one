import { Contact, Globe, History, Package, LayoutDashboard, type LucideIcon, MonitorSmartphone, ShieldCheck, UserRound, Users } from 'lucide-react'
import { P, type PermissionCode } from '../../lib/permissions'

type NavTo = '/' | '/dashboard' | '/profile' | '/sessions' | '/admin/users' | '/admin/roles' | '/admin/audit' | '/admin/products' | '/admin/site'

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

export interface NavItem {
  to: NavTo
  label: NavLabel
  icon: LucideIcon
  permission?: PermissionCode
}

export const MAIN_NAV: readonly NavItem[] = [
  { to: '/dashboard', label: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/profile', label: 'nav.profile', icon: UserRound },
  { to: '/sessions', label: 'nav.sessions', icon: MonitorSmartphone },
]

export const CATALOG_NAV: readonly NavItem[] = [
  { to: '/admin/products', label: 'catalog.nav.products', icon: Package, permission: P.productsRead },
  { to: '/admin/site', label: 'catalog.nav.site', icon: Contact, permission: P.siteUpdate },
  { to: '/', label: 'catalog.nav.viewWebsite', icon: Globe },
]

export const ADMIN_NAV: readonly NavItem[] = [
  { to: '/admin/users', label: 'nav.users', icon: Users, permission: P.usersRead },
  { to: '/admin/roles', label: 'nav.roles', icon: ShieldCheck, permission: P.rolesRead },
  { to: '/admin/audit', label: 'nav.audit', icon: History, permission: P.auditRead },
]

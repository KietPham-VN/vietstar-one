import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import {
  AppShell as UiAppShell,
  Avatar,
  type BreadcrumbItem,
  Breadcrumbs,
  Button,
  type CommandItem,
  CommandPalette,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  SidebarLink,
  SidebarSection,
  ThemeToggle,
} from '@vietstar/ui'
import {
  ChevronDown,
  Contact,
  Globe,
  History,
  Package,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  MonitorSmartphone,
  Plus,
  ShieldCheck,
  UserRound,
  Users,
} from 'lucide-react'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { type CurrentUser, CurrentUserContext } from '../auth/current-user-context'
import { clearCsrfToken } from '../lib/csrf'
import { hasCode } from '../lib/errors'
import { hasGlobalPermission, P, type PermissionCode } from '../lib/permissions'
import { announceSignOut } from '../lib/session-broadcast'
import { BrandMark } from './brand-mark'
import { LanguageSwitcher } from './language-switcher'
import { ErrorState, LoadingState } from './states'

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

interface NavItem {
  to: NavTo
  label: NavLabel
  icon: LucideIcon
  permission?: PermissionCode
}

const MAIN_NAV: readonly NavItem[] = [
  { to: '/dashboard', label: 'nav.dashboard', icon: LayoutDashboard },
  { to: '/profile', label: 'nav.profile', icon: UserRound },
  { to: '/sessions', label: 'nav.sessions', icon: MonitorSmartphone },
]

const CATALOG_NAV: readonly NavItem[] = [
  { to: '/admin/products', label: 'catalog.nav.products', icon: Package, permission: P.productsRead },
  { to: '/admin/site', label: 'catalog.nav.site', icon: Contact, permission: P.siteUpdate },
  { to: '/', label: 'catalog.nav.viewWebsite', icon: Globe },
]

const ADMIN_NAV: readonly NavItem[] = [
  { to: '/admin/users', label: 'nav.users', icon: Users, permission: P.usersRead },
  { to: '/admin/roles', label: 'nav.roles', icon: ShieldCheck, permission: P.rolesRead },
  { to: '/admin/audit', label: 'nav.audit', icon: History, permission: P.auditRead },
]

/**
 * Authenticated layout. It loads the current user (which also yields the CSRF
 * token after a reload) and only renders child routes once that succeeds, so
 * no other call is made without a known session.
 */
export function AppShell(): JSX.Element {
  const { t } = useTranslation()
  const me = useQuery(AuthService.method.getCurrentUser, {}, { staleTime: 30_000 })

  const current = useMemo<CurrentUser | null>(
    () => (me.data?.user ? { user: me.data.user, permissions: me.data.permissions } : null),
    [me.data],
  )

  if (me.isPending || (me.isError && hasCode(me.error, Code.Unauthenticated))) {
    // Unauthenticated is handled globally (redirect to /login); keep a neutral state meanwhile.
    return (
      <div className="flex min-h-svh items-center justify-center bg-background">
        <LoadingState />
      </div>
    )
  }
  if (me.isError || !current) {
    return (
      <main className="mx-auto max-w-lg p-8">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      </main>
    )
  }

  const visible = (items: readonly NavItem[]) =>
    items.filter((item) => !item.permission || hasGlobalPermission(current.permissions, item.permission))
  const visibleAdmin = visible(ADMIN_NAV)
  const visibleCatalog = visible(CATALOG_NAV)
  const name = current.user.displayName || current.user.username

  return (
    <CurrentUserContext.Provider value={current}>
      <UiAppShell
        labels={{
          skipToContent: t('nav.skipToContent'),
          navigation: t('ui.shell.navigation'),
          collapse: t('ui.shell.collapse'),
          expand: t('ui.shell.expand'),
          openNavigation: t('ui.shell.openNavigation'),
          closeNavigation: t('ui.shell.closeNavigation'),
        }}
        brand={(collapsed) => <BrandMark compact={collapsed} inverted />}
        navigation={
          <>
            <NavSection title={t('ui.shell.sectionWorkspace')} items={MAIN_NAV} />
            <NavSection title={t('catalog.nav.section')} items={visibleCatalog} />
            {visibleAdmin.length > 0 && <NavSection title={t('nav.administration')} items={visibleAdmin} />}
          </>
        }
        topbar={
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <RouteBreadcrumbs />
            </div>
            <QuickSearch items={[...MAIN_NAV, ...visibleCatalog, ...visibleAdmin]} permissions={current.permissions} />
          </div>
        }
        actions={
          <>
            <div className="hidden sm:block">
              <LanguageSwitcher />
            </div>
            <ThemeToggle labels={{ toLight: t('ui.theme.toLight'), toDark: t('ui.theme.toDark') }} />
            <UserMenu name={name} username={current.user.username} />
          </>
        }
      >
        <Outlet />
      </UiAppShell>
    </CurrentUserContext.Provider>
  )
}

function NavSection({ title, items }: { title: string; items: readonly NavItem[] }) {
  const { t } = useTranslation()
  return (
    <SidebarSection title={title}>
      {items.map(({ to, label, icon }) => (
        <SidebarLink
          key={to}
          icon={icon}
          label={t(label)}
          render={(props) => <Link to={to} activeOptions={{ exact: to === '/' }} {...props} />}
        />
      ))}
    </SidebarSection>
  )
}

/** Ctrl+K palette over the destinations and actions this user may open. */
function QuickSearch({ items, permissions }: { items: readonly NavItem[]; permissions: CurrentUser['permissions'] }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const pages: CommandItem[] = items.map(({ to, label, icon }) => ({
    id: to,
    label: t(label),
    group: t('ui.command.pages'),
    keywords: to,
    icon,
    onSelect: () => void navigate({ to }),
  }))
  const actions: CommandItem[] = [
    ...(hasGlobalPermission(permissions, P.usersCreate)
      ? [{ id: 'new-user', label: t('users.new'), group: t('ui.command.actions'), icon: Plus, onSelect: () => void navigate({ to: '/admin/users/new' }) }]
      : []),
    ...(hasGlobalPermission(permissions, P.productsCreate)
      ? [
          {
            id: 'new-product',
            label: t('catalog.list.new'),
            group: t('ui.command.actions'),
            icon: Plus,
            onSelect: () => void navigate({ to: '/admin/products/new' }),
          },
        ]
      : []),
    ...(hasGlobalPermission(permissions, P.rolesCreate)
      ? [{ id: 'new-role', label: t('roles.new'), group: t('ui.command.actions'), icon: Plus, onSelect: () => void navigate({ to: '/admin/roles/new' }) }]
      : []),
  ]
  return (
    <CommandPalette
      items={[...pages, ...actions]}
      labels={{
        title: t('ui.command.title'),
        placeholder: t('ui.command.placeholder'),
        empty: t('ui.command.empty'),
        trigger: t('ui.command.trigger'),
      }}
    />
  )
}

/** Breadcrumb trail derived from the current path; details pages show their section. */
function RouteBreadcrumbs() {
  const { t } = useTranslation()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const home: BreadcrumbItem = {
    label: t('ui.shell.home'),
    link: (className) => (
      <Link to="/dashboard" className={className}>
        {t('ui.shell.home')}
      </Link>
    ),
  }
  const section = (to: '/admin/users' | '/admin/roles' | '/admin/products', label: string): BreadcrumbItem => ({
    label,
    link: (className) => (
      <Link to={to} className={className}>
        {label}
      </Link>
    ),
  })

  let items: BreadcrumbItem[]
  if (pathname === '/dashboard') items = [{ label: t('nav.dashboard') }]
  else if (pathname === '/profile') items = [home, { label: t('nav.profile') }]
  else if (pathname === '/sessions') items = [home, { label: t('nav.sessions') }]
  else if (pathname === '/admin/users') items = [home, { label: t('nav.users') }]
  else if (pathname === '/admin/users/new') items = [home, section('/admin/users', t('nav.users')), { label: t('users.create.title') }]
  else if (pathname.startsWith('/admin/users/'))
    items = [home, section('/admin/users', t('nav.users')), { label: t('users.detail.title') }]
  else if (pathname === '/admin/roles') items = [home, { label: t('nav.roles') }]
  else if (pathname === '/admin/roles/new') items = [home, section('/admin/roles', t('nav.roles')), { label: t('roles.editor.createTitle') }]
  else if (pathname.startsWith('/admin/roles/')) items = [home, section('/admin/roles', t('nav.roles')), { label: t('ui.roles.matrix') }]
  else if (pathname === '/admin/audit') items = [home, { label: t('nav.audit') }]
  else if (pathname === '/admin/products') items = [home, { label: t('catalog.nav.products') }]
  else if (pathname === '/admin/products/new')
    items = [home, section('/admin/products', t('catalog.nav.products')), { label: t('catalog.create.title') }]
  else if (pathname.startsWith('/admin/products/'))
    items = [home, section('/admin/products', t('catalog.nav.products')), { label: t('catalog.editor.tabDetails') }]
  else if (pathname === '/admin/site') items = [home, { label: t('catalog.nav.site') }]
  else items = [home]

  return <Breadcrumbs label={t('ui.shell.breadcrumb')} items={items} />
}

function UserMenu({ name, username }: { name: string; username: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const logout = useMutation(AuthService.method.logout)

  async function signOut() {
    try {
      await logout.mutateAsync({})
    } catch {
      // Local state is dropped regardless; the server session may already be gone.
    }
    clearCsrfToken()
    queryClient.clear()
    announceSignOut()
    await navigate({ to: '/login', replace: true })
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        {/* Named by its content, so the visible display name is part of it (WCAG 2.5.3). */}
        <Button variant="ghost" size="sm" className="gap-2 pr-2 pl-1">
          <span aria-hidden>
            <Avatar name={name} className="size-6 text-label-sm" />
          </span>
          <span className="hidden max-w-40 truncate md:inline">{name}</span>
          <span className="sr-only">{t('nav.userMenu')}</span>
          <ChevronDown aria-hidden className="text-muted" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60">
        <DropdownMenuLabel>
          <span className="block truncate text-label-lg text-foreground">{name}</span>
          <span className="block truncate font-mono text-mono-sm">{username}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/profile">
            <UserRound aria-hidden />
            {t('nav.profile')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link to="/sessions">
            <MonitorSmartphone aria-hidden />
            {t('nav.sessions')}
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={logout.isPending}
          onSelect={(event) => {
            event.preventDefault()
            void signOut()
          }}
        >
          <LogOut aria-hidden />
          {logout.isPending ? t('nav.loggingOut') : t('nav.logout')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

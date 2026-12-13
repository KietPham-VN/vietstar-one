import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useQuery } from '@connectrpc/connect-query'
import { Link, Outlet } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { AppShell as UiAppShell, SidebarLink, SidebarSection } from '@vietstar/ui'
import { useCallback, useMemo } from 'react'
import { type CurrentUser, CurrentUserContext } from '../../auth/current-user-context'
import { useSessionExpiryWatch } from '../../auth/use-session-expiry-watch'
import { hasCode } from '../../lib/errors'
import { hasGlobalPermission, type PermissionCode } from '../../lib/permissions'
import { sessionDeadlines } from '../../lib/session-lifetime'
import { BrandMark } from '../../components/brand-mark'
import { ErrorState, LoadingState } from '../../components/states'
import { ThemeSwitcher } from '../../components/theme-switcher'
import { type Destination, NAV_SECTIONS, visible } from './navigation'
import { QuickSearch } from './quick-search'
import { RouteBreadcrumbs } from './route-breadcrumbs'
import { UserMenu } from './user-menu'

/**
 * Authenticated layout. It loads the current user (which also yields the CSRF
 * token after a reload) and only renders child routes once that succeeds, so
 * no other call is made without a known session. It also watches the
 * session's lifetime, so an expired session leads to the sign-in page even
 * when the user does nothing.
 */
export function AppShell(): JSX.Element {
  const me = useQuery(AuthService.method.getCurrentUser, {}, { staleTime: 30_000 })

  const current = useMemo<CurrentUser | null>(
    () => (me.data?.user ? { user: me.data.user, permissions: me.data.permissions } : null),
    [me.data],
  )
  const deadlines = useMemo(() => sessionDeadlines(me.data?.session, me.dataUpdatedAt), [me.data, me.dataUpdatedAt])
  const { refetch } = me
  const recheck = useCallback(() => void refetch(), [refetch])
  useSessionExpiryWatch(deadlines, me.dataUpdatedAt, recheck)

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

  const can = (code: PermissionCode) => hasGlobalPermission(current.permissions, code)
  const sections = NAV_SECTIONS.map((section) => ({ ...section, items: visible(section.items, can) })).filter((s) => s.items.length > 0)
  const name = current.user.displayName || current.user.username

  return (
    <CurrentUserContext.Provider value={current}>
      <UiAppShell
        labels={{
          skipToContent: 'Chuyển đến nội dung chính',
          navigation: 'Điều hướng chính',
          collapse: 'Thu gọn thanh điều hướng',
          expand: 'Mở rộng thanh điều hướng',
          openNavigation: 'Mở menu điều hướng',
          closeNavigation: 'Đóng menu điều hướng',
        }}
        brand={(collapsed) => <BrandMark compact={collapsed} inverted />}
        navigation={
          <>
            {sections.map((section) => (
              <NavSection key={section.title} title={section.title} items={section.items} />
            ))}
          </>
        }
        topbar={
          <div className="flex min-w-0 items-center gap-3">
            <div className="min-w-0 flex-1">
              <RouteBreadcrumbs />
            </div>
            <QuickSearch destinations={sections.flatMap((section) => section.items)} can={can} />
          </div>
        }
        actions={
          <>
            <div className="hidden sm:block"></div>
            <ThemeSwitcher />
            <UserMenu name={name} username={current.user.username} />
          </>
        }
      >
        <Outlet />
      </UiAppShell>
    </CurrentUserContext.Provider>
  )
}

function NavSection({ title, items }: { title: string; items: readonly Destination[] }) {
  return (
    <SidebarSection title={title}>
      {items.map(({ to, label, icon }) => (
        <SidebarLink
          key={to}
          icon={icon}
          label={label}
          render={(props) => <Link to={to} activeOptions={{ exact: to === '/' }} {...props} />}
        />
      ))}
    </SidebarSection>
  )
}

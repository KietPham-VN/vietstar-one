import type { JSX } from 'react'
import { Code } from '@connectrpc/connect'
import { useQuery } from '@connectrpc/connect-query'
import { Link, Outlet } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { AppShell as UiAppShell, SidebarLink, SidebarSection } from '@vietstar/ui'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { type CurrentUser, CurrentUserContext } from '../../auth/current-user-context'
import { hasCode } from '../../lib/errors'
import { hasGlobalPermission, type PermissionCode } from '../../lib/permissions'
import { BrandMark } from '../../components/brand-mark'
import { LanguageSwitcher } from '../../components/language-switcher'
import { ErrorState, LoadingState } from '../../components/states'
import { ThemeSwitcher } from '../../components/theme-switcher'
import { type Destination, NAV_SECTIONS, visible } from './navigation'
import { QuickSearch } from './quick-search'
import { RouteBreadcrumbs } from './route-breadcrumbs'
import { UserMenu } from './user-menu'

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

  const can = (code: PermissionCode) => hasGlobalPermission(current.permissions, code)
  const sections = NAV_SECTIONS.map((section) => ({ ...section, items: visible(section.items, can) })).filter((s) => s.items.length > 0)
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
            {sections.map((section) => (
              <NavSection key={section.title} title={t(section.title)} items={section.items} />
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
            <div className="hidden sm:block">
              <LanguageSwitcher />
            </div>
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

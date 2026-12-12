import type { JSX } from 'react'
import { useTransport } from '@connectrpc/connect-query'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Avatar, Badge, Button, Code, PageHeader, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ChevronRight, History, Package, type LucideIcon, MonitorSmartphone, RefreshCw, ShieldCheck, UserRound, Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCan, useCurrentUser } from '../auth/current-user-context'
import { StatusBadge } from '../components/identity-labels'
import { P, type PermissionCode } from '../lib/permissions'
import { systemPingOptions } from '../system-ping'

type QuickTo = '/admin/products' | '/admin/users' | '/admin/roles' | '/admin/audit' | '/sessions' | '/profile'
type QuickLabel = 'catalog.nav.products' | 'nav.users' | 'nav.roles' | 'nav.audit' | 'nav.sessions' | 'nav.profile'
type QuickHint = 'ui.dashboard.productsHint' | 'ui.dashboard.usersHint' | 'ui.dashboard.rolesHint' | 'ui.dashboard.auditHint' | 'ui.dashboard.sessionsHint' | 'ui.dashboard.profileHint'

const QUICK_LINKS: { to: QuickTo; label: QuickLabel; hint: QuickHint; icon: LucideIcon; permission?: PermissionCode }[] = [
  { to: '/admin/products', label: 'catalog.nav.products', hint: 'ui.dashboard.productsHint', icon: Package, permission: P.productsRead },
  { to: '/admin/users', label: 'nav.users', hint: 'ui.dashboard.usersHint', icon: Users, permission: P.usersRead },
  { to: '/admin/roles', label: 'nav.roles', hint: 'ui.dashboard.rolesHint', icon: ShieldCheck, permission: P.rolesRead },
  { to: '/admin/audit', label: 'nav.audit', hint: 'ui.dashboard.auditHint', icon: History, permission: P.auditRead },
  { to: '/sessions', label: 'nav.sessions', hint: 'ui.dashboard.sessionsHint', icon: MonitorSmartphone },
  { to: '/profile', label: 'nav.profile', hint: 'ui.dashboard.profileHint', icon: UserRound },
]

/** Landing page: the signed-in account, real server status and links the user may open. No synthetic metrics. */
export function DashboardPage(): JSX.Element {
  const { t } = useTranslation()
  const { user, permissions } = useCurrentUser()
  const can = useCan()
  const transport = useTransport()
  const ping = useQuery(systemPingOptions(transport))
  const name = user.displayName || user.username
  const links = QUICK_LINKS.filter((link) => !link.permission || can(link.permission))

  return (
    <>
      <PageHeader title={t('dashboard.title')} description={t('dashboard.welcome', { name })} />
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Panel>
          <PanelHeader title={t('ui.dashboard.quickLinks')} />
          <ul className="divide-y divide-border">
            {links.map(({ to, label, hint, icon: Icon }) => (
              <li key={to}>
                <Link
                  to={to}
                  className="flex items-center gap-3 px-4 py-3 transition-colors duration-100 ease-out hover:bg-surface-subtle focus-visible:outline-offset-[-2px]"
                >
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-subtle text-muted">
                    <Icon aria-hidden className="size-4" strokeWidth={1.75} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-label-lg text-foreground">{t(label)}</span>
                    <span className="block text-body-sm text-muted">{t(hint)}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 text-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-4">
          <Panel>
            <PanelHeader title={t('ui.dashboard.account')} />
            <PanelBody className="space-y-3">
              <div className="flex items-center gap-3">
                <Avatar name={name} className="size-10" />
                <div className="min-w-0">
                  <p className="truncate text-label-lg text-foreground">{name}</p>
                  <Code className="text-muted">{user.username}</Code>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge status={user.status} />
                <Badge tone="primary" className="tabular-nums">
                  {t('ui.dashboard.permissionCount', { count: permissions.length })}
                </Badge>
              </div>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader
              title={t('ui.dashboard.system')}
              actions={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={t('dashboard.checkConnection')}
                  title={t('dashboard.checkConnection')}
                  disabled={ping.isFetching}
                  onClick={() => void ping.refetch()}
                >
                  <RefreshCw aria-hidden className={ping.isFetching ? 'animate-spin' : undefined} />
                </Button>
              }
            />
            <PanelBody>
              <p role="status" className="flex items-center gap-2 text-body-md text-foreground">
                {ping.isPending && <Badge dot>{t('dashboard.connecting')}</Badge>}
                {ping.isError && (
                  <Badge dot tone="danger">
                    {t('dashboard.connectionFailed')}
                  </Badge>
                )}
                {ping.data && (
                  <Badge dot tone="success">
                    {t('dashboard.connected', { version: ping.data.version })}
                  </Badge>
                )}
              </p>
            </PanelBody>
          </Panel>
        </div>
      </div>
    </>
  )
}

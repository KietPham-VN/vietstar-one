import type { JSX } from 'react'
import { useTransport } from '@connectrpc/connect-query'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Avatar, Badge, Button, Code, PageHeader, Panel, PanelBody, PanelHeader } from '@vietstar/ui'
import { ChevronRight, RefreshCw } from 'lucide-react'
import { useCan, useCurrentUser } from '../auth/current-user-context'
import { StatusBadge } from '../components/identity-labels'
import { DASHBOARD_LINKS, visible } from '../features/shell/navigation'
import { systemPingOptions } from '../system-ping'

/** Landing page: the signed-in account, real server status and links the user may open. No synthetic metrics. */
export function DashboardPage(): JSX.Element {
  const { user, permissions } = useCurrentUser()
  const can = useCan()
  const transport = useTransport()
  const ping = useQuery(systemPingOptions(transport))
  const name = user.displayName || user.username
  const links = visible(DASHBOARD_LINKS, can)

  return (
    <>
      <PageHeader title="Tổng quan" description={`Xin chào, ${name}!`} />
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Panel>
          <PanelHeader title="Truy cập nhanh" />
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
                    <span className="block text-label-lg text-foreground">{label}</span>
                    <span className="block text-body-sm text-muted">{hint}</span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 text-faint" />
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <div className="space-y-4">
          <Panel>
            <PanelHeader title="Tài khoản của bạn" />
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
                  {`${permissions.length} quyền hiệu lực`}
                </Badge>
              </div>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader
              title="Trạng thái hệ thống"
              actions={
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Kiểm tra kết nối"
                  title="Kiểm tra kết nối"
                  disabled={ping.isFetching}
                  onClick={() => void ping.refetch()}
                >
                  <RefreshCw aria-hidden className={ping.isFetching ? 'animate-spin' : undefined} />
                </Button>
              }
            />
            <PanelBody>
              <p role="status" className="flex items-center gap-2 text-body-md text-foreground">
                {ping.isPending && <Badge dot>Đang kết nối đến máy chủ…</Badge>}
                {ping.isError && (
                  <Badge dot tone="danger">
                    Không thể kết nối đến máy chủ.
                  </Badge>
                )}
                {ping.data && (
                  <Badge dot tone="success">
                    {`Đã kết nối máy chủ phiên bản ${ping.data.version}`}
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

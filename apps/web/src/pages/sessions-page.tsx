import type { JSX } from 'react'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type Session, SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import {
  type AppColumns,
  Badge,
  Button,
  Code,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  notify,
  PageHeader,
  Panel,
  PanelBody,
  PanelHeader,
} from '@vietstar/ui'
import { Globe, LogOut, MonitorSmartphone, TerminalSquare } from 'lucide-react'
import { useMemo } from 'react'
import { useSignOutLocally } from '../auth/use-sign-out-locally'
import { MutationConfirmDialog } from '../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../components/use-confirm-target'
import { DateTime } from '../components/date-time'
import { QueryState } from '../components/states'
import { describeUserAgent } from '../lib/user-agent'

const helper = createAppColumnHelper<Session>()
const NO_SESSIONS: Session[] = []

function sessionKindLabel(kind: SessionKind) {
  switch (kind) {
    case SessionKind.BROWSER:
      return 'Trình duyệt' as const
    case SessionKind.NATIVE:
      return 'Ứng dụng / API' as const
    default:
      return 'Không xác định' as const
  }
}

function DeviceCell({ session }: { session: Session }) {
  const device = describeUserAgent(session.userAgent)
  const Icon = session.kind === SessionKind.NATIVE ? TerminalSquare : Globe
  return (
    <div className="flex items-center gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-subtle text-muted">
        <Icon aria-hidden className="size-4" strokeWidth={1.75} />
      </span>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-label-lg text-foreground" title={session.userAgent || undefined}>
            {device ? [device.browser, device.os].filter(Boolean).join(' · ') : 'Không rõ'}
          </span>
          {session.current && <Badge tone="primary">Phiên hiện tại</Badge>}
        </div>
        <Code className="text-body-sm text-muted">{sessionKindLabel(session.kind)}</Code>
      </div>
    </div>
  )
}

export function SessionsPage(): JSX.Element {
  const signOutLocally = useSignOutLocally()
  const sessions = useQuery(SessionService.method.listSessions, {})
  const revoke = useMutation(SessionService.method.revokeSession)
  const logoutAll = useMutation(AuthService.method.logoutAll)
  const revoking = useConfirmTarget<Session>()
  const loggingOutAll = useConfirmTarget<true>()
  const rows = sessions.data?.sessions ?? NO_SESSIONS
  const openRevoke = revoking.open

  async function confirmRevoke() {
    const session = revoking.target
    if (!session) return
    const wasCurrent = session.current
    try {
      await revoke.mutateAsync({ sessionId: session.id })
    } catch {
      return
    }
    revoking.close()
    if (wasCurrent) {
      await signOutLocally()
      return
    }
    notify.success('Đã thu hồi phiên đăng nhập.')
    await sessions.refetch()
  }

  async function confirmLogoutAll() {
    try {
      await logoutAll.mutateAsync({})
    } catch {
      return
    }
    await signOutLocally()
  }

  const columns: AppColumns<Session> = useMemo(
    () =>
      helper.columns([
        helper.display({ id: 'device', header: () => 'Thiết bị', cell: (info) => <DeviceCell session={info.row.original} /> }),
        helper.display({ id: 'created', header: () => 'Bắt đầu', cell: (info) => <DateTime value={info.row.original.createdAt} /> }),
        helper.display({
          id: 'lastSeen',
          header: () => 'Hoạt động gần nhất',
          cell: (info) => <DateTime value={info.row.original.lastSeenAt} />,
        }),
        helper.display({
          id: 'idle',
          header: () => 'Hết hạn nếu không hoạt động',
          cell: (info) => <DateTime value={info.row.original.idleExpiresAt} />,
        }),
        helper.display({
          id: 'absolute',
          header: () => 'Hết hạn tuyệt đối',
          cell: (info) => <DateTime value={info.row.original.absoluteExpiresAt} />,
        }),
        helper.display({
          id: 'actions',
          header: () => <span className="sr-only">Thao tác</span>,
          meta: { className: 'text-right' },
          cell: (info) => (
            <Button variant="destructive-outline" size="sm" onClick={() => openRevoke(info.row.original)}>
              Thu hồi
            </Button>
          ),
        }),
      ]),
    [openRevoke],
  )

  return (
    <>
      <PageHeader title="Phiên đăng nhập" description="Các phiên đang hoạt động của tài khoản bạn." />
      <div className="space-y-4">
        <Panel>
          <PanelHeader title="Phiên đăng nhập" description={sessions.data ? `${rows.length} phiên đang hoạt động` : undefined} />
          <QueryState query={sessions} skeleton={{ columns: 5, rows: 3 }}>
            <DataTable
              label="Phiên đăng nhập"
              columns={columns}
              data={rows}
              getRowId={(row) => row.id}
              empty={<EmptyState title="Không có phiên đăng nhập nào đang hoạt động." />}
              className="rounded-none border-0"
            />
          </QueryState>
        </Panel>
        <Panel className="border-error/30">
          <PanelBody className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <MonitorSmartphone aria-hidden className="mt-0.5 size-4 text-error" strokeWidth={1.75} />
              <div className="space-y-0.5">
                <h2 className="text-headline-sm text-foreground">Đăng xuất khỏi mọi thiết bị</h2>
                <p className="text-body-md text-muted">Thu hồi mọi phiên của tài khoản, kể cả phiên hiện tại trên trình duyệt này.</p>
              </div>
            </div>
            <Button variant="destructive" onClick={() => loggingOutAll.open(true)}>
              <LogOut aria-hidden />
              Đăng xuất khỏi mọi thiết bị
            </Button>
          </PanelBody>
        </Panel>
      </div>
      <MutationConfirmDialog
        open={revoking.target !== null}
        onClose={revoking.close}
        mutation={revoke}
        title="Thu hồi phiên đăng nhập?"
        description={
          revoking.target?.current
            ? 'Đây là phiên hiện tại. Bạn sẽ bị đăng xuất khỏi trình duyệt này.'
            : 'Thiết bị dùng phiên này sẽ bị đăng xuất ngay lập tức.'
        }
        confirmLabel="Thu hồi"
        destructive
        onConfirm={() => void confirmRevoke()}
      />
      <MutationConfirmDialog
        open={loggingOutAll.target !== null}
        onClose={loggingOutAll.close}
        mutation={logoutAll}
        title="Đăng xuất khỏi mọi thiết bị?"
        description="Tất cả phiên đăng nhập của bạn, kể cả phiên hiện tại, sẽ bị thu hồi."
        confirmLabel="Đăng xuất khỏi mọi thiết bị"
        destructive
        onConfirm={() => void confirmLogoutAll()}
      />
    </>
  )
}

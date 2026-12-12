import type { JSX } from 'react'
import { useMutation, useQuery } from '@connectrpc/connect-query'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { AuthService } from '@vietstar/api-client/identity/auth'
import { type Session, SessionKind, SessionService } from '@vietstar/api-client/identity/sessions'
import {
  type AppColumns,
  Badge,
  Button,
  Code,
  ConfirmDialog,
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
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ErrorAlert } from '../components/error-alert'
import { DateTime } from '../components/identity-labels'
import { QueryState } from '../components/states'
import { clearCsrfToken } from '../lib/csrf'
import { announceSignOut } from '../lib/session-broadcast'
import { describeUserAgent } from '../lib/user-agent'

const helper = createAppColumnHelper<Session>()
const NO_SESSIONS: Session[] = []

function kindKey(kind: SessionKind) {
  switch (kind) {
    case SessionKind.BROWSER:
      return 'sessions.browser' as const
    case SessionKind.NATIVE:
      return 'sessions.native' as const
    default:
      return 'sessions.unspecified' as const
  }
}

function DeviceCell({ session }: { session: Session }) {
  const { t } = useTranslation()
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
            {device ? [device.browser, device.os].filter(Boolean).join(' · ') : t('sessions.unknownAgent')}
          </span>
          {session.current && <Badge tone="primary">{t('sessions.current')}</Badge>}
        </div>
        <Code className="text-body-sm text-muted">{t(kindKey(session.kind))}</Code>
      </div>
    </div>
  )
}

export function SessionsPage(): JSX.Element {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const sessions = useQuery(SessionService.method.listSessions, {})
  const revoke = useMutation(SessionService.method.revokeSession)
  const logoutAll = useMutation(AuthService.method.logoutAll)
  const [pendingRevoke, setPendingRevoke] = useState<Session | null>(null)
  const [confirmAll, setConfirmAll] = useState(false)
  const rows = sessions.data?.sessions ?? NO_SESSIONS
  const resetRevoke = revoke.reset

  async function signOutLocally() {
    clearCsrfToken()
    queryClient.clear()
    announceSignOut()
    await navigate({ to: '/login', replace: true })
  }

  async function confirmRevoke() {
    if (!pendingRevoke) return
    const wasCurrent = pendingRevoke.current
    try {
      await revoke.mutateAsync({ sessionId: pendingRevoke.id })
    } catch {
      return
    }
    setPendingRevoke(null)
    if (wasCurrent) {
      await signOutLocally()
      return
    }
    notify.success(t('sessions.revoked'))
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
        helper.display({ id: 'device', header: () => t('sessions.userAgent'), cell: (info) => <DeviceCell session={info.row.original} /> }),
        helper.display({ id: 'created', header: () => t('sessions.createdAt'), cell: (info) => <DateTime value={info.row.original.createdAt} /> }),
        helper.display({ id: 'lastSeen', header: () => t('sessions.lastSeenAt'), cell: (info) => <DateTime value={info.row.original.lastSeenAt} /> }),
        helper.display({ id: 'idle', header: () => t('sessions.idleExpiresAt'), cell: (info) => <DateTime value={info.row.original.idleExpiresAt} /> }),
        helper.display({
          id: 'absolute',
          header: () => t('sessions.absoluteExpiresAt'),
          cell: (info) => <DateTime value={info.row.original.absoluteExpiresAt} />,
        }),
        helper.display({
          id: 'actions',
          header: () => <span className="sr-only">{t('common.actions')}</span>,
          meta: { className: 'text-right' },
          cell: (info) => (
            <Button
              variant="destructive-outline"
              size="sm"
              onClick={() => {
                resetRevoke()
                setPendingRevoke(info.row.original)
              }}
            >
              {t('sessions.revoke')}
            </Button>
          ),
        }),
      ]),
    [t, resetRevoke],
  )

  return (
    <>
      <PageHeader title={t('sessions.title')} description={t('sessions.description')} />
      <div className="space-y-4">
        <Panel>
          <PanelHeader
            title={t('sessions.title')}
            description={sessions.data ? t('ui.sessions.count', { count: rows.length }) : undefined}
          />
          <QueryState query={sessions} skeleton={{ columns: 5, rows: 3 }}>
            <DataTable
              label={t('sessions.title')}
              columns={columns}
              data={rows}
              getRowId={(row) => row.id}
              empty={<EmptyState title={t('sessions.empty')} />}
              className="rounded-none border-0"
            />
          </QueryState>
        </Panel>
        <Panel className="border-error/30">
          <PanelBody className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <MonitorSmartphone aria-hidden className="mt-0.5 size-4 text-error" strokeWidth={1.75} />
              <div className="space-y-0.5">
                <h2 className="text-headline-sm text-foreground">{t('ui.sessions.dangerTitle')}</h2>
                <p className="text-body-md text-muted">{t('ui.sessions.dangerBody')}</p>
              </div>
            </div>
            <Button
              variant="destructive"
              onClick={() => {
                logoutAll.reset()
                setConfirmAll(true)
              }}
            >
              <LogOut aria-hidden />
              {t('sessions.logoutAll')}
            </Button>
          </PanelBody>
        </Panel>
      </div>
      <ConfirmDialog
        open={pendingRevoke !== null}
        onOpenChange={(open) => !open && setPendingRevoke(null)}
        title={t('sessions.revokeTitle')}
        description={pendingRevoke?.current ? t('sessions.revokeCurrentBody') : t('sessions.revokeBody')}
        confirmLabel={t('sessions.revoke')}
        cancelLabel={t('common.cancel')}
        destructive
        pending={revoke.isPending}
        onConfirm={() => void confirmRevoke()}
      >
        {revoke.error && <ErrorAlert error={revoke.error} className="mt-3" />}
      </ConfirmDialog>
      <ConfirmDialog
        open={confirmAll}
        onOpenChange={setConfirmAll}
        title={t('sessions.logoutAllTitle')}
        description={t('sessions.logoutAllBody')}
        confirmLabel={t('sessions.logoutAll')}
        cancelLabel={t('common.cancel')}
        destructive
        pending={logoutAll.isPending}
        onConfirm={() => void confirmLogoutAll()}
      >
        {logoutAll.error && <ErrorAlert error={logoutAll.error} className="mt-3" />}
      </ConfirmDialog>
    </>
  )
}

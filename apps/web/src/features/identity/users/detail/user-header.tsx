import { useMutation } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { type User, UserStatus } from '@vietstar/api-client/identity'
import { SessionService } from '@vietstar/api-client/identity/sessions'
import { UserService } from '@vietstar/api-client/identity/users'
import { Avatar, Badge, Button, notify, PageHeader } from '@vietstar/ui'
import { ArrowLeft, LogOut, UserRound, UserX } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../../../auth/current-user-context'
import { MutationConfirmDialog } from '../../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../../components/use-confirm-target'
import { StatusBadge } from '../../../../components/identity-labels'
import { P } from '../../../../lib/permissions'
import { useRefreshAccess } from './use-refresh-access'

export function UserHeader({ user }: { user: User }) {
  const { t } = useTranslation()
  const can = useCan()
  const refresh = useRefreshAccess()
  const confirm = useConfirmTarget<'status' | 'sessions'>()
  const disable = useMutation(UserService.method.disableUser)
  const enable = useMutation(UserService.method.enableUser)
  const revokeSessions = useMutation(SessionService.method.revokeUserSessions)
  const isDisabled = user.status === UserStatus.DISABLED
  const statusMutation = isDisabled ? enable : disable
  const name = user.displayName || user.username

  async function confirmStatus() {
    try {
      await statusMutation.mutateAsync({ userId: user.id, expectedVersion: user.version })
    } catch {
      return
    }
    confirm.close()
    await refresh()
  }

  async function confirmRevokeSessions() {
    let count: bigint
    try {
      count = (await revokeSessions.mutateAsync({ userId: user.id })).revokedSessions
    } catch {
      return
    }
    confirm.close()
    notify.success(t('users.detail.revokedSessions', { count: Number(count) }))
  }

  return (
    <>
      <div className="mb-3">
        <Link to="/admin/users" className="inline-flex items-center gap-1.5 text-label-md text-muted hover:text-foreground">
          <ArrowLeft aria-hidden className="size-3.5" />
          {t('users.detail.backToList')}
        </Link>
      </div>
      <PageHeader
        leading={<Avatar name={name} className="size-11 text-label-lg" />}
        title={name}
        meta={
          <>
            <Badge variant="outline" className="font-mono">
              {user.username}
            </Badge>
            <StatusBadge status={user.status} />
          </>
        }
        description={user.email}
        actions={
          <>
            {can(P.sessionsRevoke) && (
              <Button
                variant="secondary"
                onClick={() => confirm.open('sessions')}
              >
                <LogOut aria-hidden />
                {t('users.detail.revokeSessions')}
              </Button>
            )}
            {can(P.usersDisable) && (
              <Button
                variant={isDisabled ? 'secondary' : 'destructive-outline'}
                onClick={() => confirm.open('status')}
              >
                {isDisabled ? <UserRound aria-hidden /> : <UserX aria-hidden />}
                {isDisabled ? t('users.detail.enable') : t('users.detail.disable')}
              </Button>
            )}
          </>
        }
      />
      <MutationConfirmDialog
        open={confirm.target === 'status'}
        onClose={confirm.close}
        mutation={statusMutation}
        title={isDisabled ? t('users.detail.enableTitle') : t('users.detail.disableTitle')}
        description={
          isDisabled
            ? t('users.detail.enableBody', { username: user.username })
            : t('users.detail.disableBody', { username: user.username })
        }
        confirmLabel={isDisabled ? t('users.detail.enable') : t('users.detail.disable')}
        destructive={!isDisabled}
        onConfirm={() => void confirmStatus()}
      />
      <MutationConfirmDialog
        open={confirm.target === 'sessions'}
        onClose={confirm.close}
        mutation={revokeSessions}
        title={t('users.detail.revokeSessionsTitle')}
        description={t('users.detail.revokeSessionsBody', { username: user.username })}
        confirmLabel={t('sessions.revoke')}
        destructive
        onConfirm={() => void confirmRevokeSessions()}
      />
    </>
  )
}

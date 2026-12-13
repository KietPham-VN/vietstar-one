import { useMutation, useQuery } from '@connectrpc/connect-query'
import { type PermissionGrant, PermissionService } from '@vietstar/api-client/identity/permissions'
import { type AppColumns, Button, Code, createAppColumnHelper, DataTable, EmptyState, Panel, PanelHeader } from '@vietstar/ui'
import { useMemo } from 'react'
import { useCan } from '../../../../auth/current-user-context'
import { MutationConfirmDialog } from '../../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../../components/use-confirm-target'
import { DateTime, Expiry } from '../../../../components/date-time'
import { ScopeLabel } from '../../../../components/identity-labels'
import { QueryState } from '../../../../components/states'
import { P } from '../../../../lib/permissions'
import { useRefreshAccess } from './use-refresh-access'
import { GrantPermissionForm } from './grant-permission-form'

const grantHelper = createAppColumnHelper<PermissionGrant>()

const NO_GRANTS: PermissionGrant[] = []

export function DirectGrantsPanel({ userId }: { userId: string }) {
  const can = useCan()
  const canRevoke = can(P.permissionsRevoke)
  const refresh = useRefreshAccess()
  const grants = useQuery(PermissionService.method.listPermissionGrants, { userId })
  const revoke = useMutation(PermissionService.method.revokePermission)
  const revoking = useConfirmTarget<PermissionGrant>()
  const openRevoke = revoking.open

  async function confirmRevoke() {
    if (!revoking.target) return
    try {
      await revoke.mutateAsync({ grantId: revoking.target.id })
    } catch {
      return
    }
    revoking.close()
    await refresh()
  }

  const columns: AppColumns<PermissionGrant> = useMemo(
    () =>
      grantHelper.columns([
        grantHelper.accessor('code', { header: () => 'Quyền', cell: (info) => <Code>{info.getValue()}</Code> }),
        grantHelper.display({ id: 'scope', header: () => 'Phạm vi', cell: (info) => <ScopeLabel scope={info.row.original.scope} /> }),
        grantHelper.display({ id: 'granted', header: () => 'Ngày cấp', cell: (info) => <DateTime value={info.row.original.grantedAt} /> }),
        grantHelper.display({ id: 'expires', header: () => 'Hết hạn', cell: (info) => <Expiry value={info.row.original.expiresAt} /> }),
        ...(canRevoke
          ? [
              grantHelper.display({
                id: 'actions',
                header: () => <span className="sr-only">Thao tác</span>,
                meta: { className: 'text-right' },
                cell: (info) => (
                  <Button variant="destructive-outline" size="sm" onClick={() => openRevoke(info.row.original)}>
                    Thu hồi
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [canRevoke, openRevoke],
  )

  return (
    <Panel>
      <PanelHeader title="Quyền cấp trực tiếp" />
      <QueryState query={grants} compact skeleton={{ columns: 4, rows: 2 }}>
        <DataTable
          label="Quyền cấp trực tiếp"
          columns={columns}
          data={grants.data?.grants ?? NO_GRANTS}
          getRowId={(row) => row.id}
          empty={<EmptyState title="Không có quyền nào được cấp trực tiếp." />}
          className="rounded-none border-0"
        />
      </QueryState>
      {can(P.permissionsGrant) && (
        <div className="border-t border-border bg-surface-subtle/50">
          <GrantPermissionForm userId={userId} onGranted={refresh} />
        </div>
      )}
      <MutationConfirmDialog
        open={revoking.target !== null}
        onClose={revoking.close}
        mutation={revoke}
        title="Thu hồi quyền?"
        description={`Quyền ${revoking.target?.code ?? ''} sẽ bị thu hồi khỏi người dùng.`}
        confirmLabel="Thu hồi"
        destructive
        onConfirm={() => void confirmRevoke()}
      />
    </Panel>
  )
}

import { useMutation, useQuery } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { type RoleAssignment, RoleService } from '@vietstar/api-client/identity/roles'
import { type AppColumns, Button, createAppColumnHelper, DataTable, EmptyState, Panel, PanelHeader } from '@vietstar/ui'
import { useMemo } from 'react'
import { useCan } from '../../../../auth/current-user-context'
import { MutationConfirmDialog } from '../../../../components/mutation-confirm-dialog'
import { useConfirmTarget } from '../../../../components/use-confirm-target'
import { DateTime, Expiry } from '../../../../components/date-time'
import { ScopeLabel } from '../../../../components/identity-labels'
import { QueryState } from '../../../../components/states'
import { P } from '../../../../lib/permissions'
import { useRefreshAccess } from './use-refresh-access'
import { AssignRoleForm } from './assign-role-form'

const assignmentHelper = createAppColumnHelper<RoleAssignment>()

const NO_ASSIGNMENTS: RoleAssignment[] = []

export function RoleAssignmentsPanel({ userId }: { userId: string }) {
  const can = useCan()
  const canAssign = can(P.rolesAssign)
  const refresh = useRefreshAccess()
  const assignments = useQuery(RoleService.method.listRoleAssignments, { userId })
  const remove = useMutation(RoleService.method.removeRoleAssignment)
  const removing = useConfirmTarget<RoleAssignment>()
  const openRemove = removing.open

  async function confirmRemove() {
    if (!removing.target) return
    try {
      await remove.mutateAsync({ assignmentId: removing.target.id })
    } catch {
      return
    }
    removing.close()
    await refresh()
  }

  const columns: AppColumns<RoleAssignment> = useMemo(
    () =>
      assignmentHelper.columns([
        assignmentHelper.accessor('roleName', {
          header: () => 'Vai trò',
          cell: (info) => (
            <Link
              to="/admin/roles/$roleId"
              params={{ roleId: info.row.original.roleId }}
              className="text-label-lg text-foreground hover:text-primary hover:underline"
            >
              {info.getValue() || info.row.original.roleId}
            </Link>
          ),
        }),
        assignmentHelper.display({ id: 'scope', header: () => 'Phạm vi', cell: (info) => <ScopeLabel scope={info.row.original.scope} /> }),
        assignmentHelper.display({
          id: 'granted',
          header: () => 'Ngày cấp',
          cell: (info) => <DateTime value={info.row.original.grantedAt} />,
        }),
        assignmentHelper.display({
          id: 'expires',
          header: () => 'Hết hạn',
          cell: (info) => <Expiry value={info.row.original.expiresAt} />,
        }),
        ...(canAssign
          ? [
              assignmentHelper.display({
                id: 'actions',
                header: () => <span className="sr-only">Thao tác</span>,
                meta: { className: 'text-right' },
                cell: (info) => (
                  <Button variant="destructive-outline" size="sm" onClick={() => openRemove(info.row.original)}>
                    Gỡ
                  </Button>
                ),
              }),
            ]
          : []),
      ]),
    [canAssign, openRemove],
  )

  return (
    <Panel>
      <PanelHeader title="Vai trò được gán" />
      <QueryState query={assignments} compact skeleton={{ columns: 4, rows: 2 }}>
        <DataTable
          label="Vai trò được gán"
          columns={columns}
          data={assignments.data?.assignments ?? NO_ASSIGNMENTS}
          getRowId={(row) => row.id}
          empty={<EmptyState title="Người dùng chưa được gán vai trò nào." />}
          className="rounded-none border-0"
        />
      </QueryState>
      {canAssign && (
        <div className="border-t border-border bg-surface-subtle/50">
          <AssignRoleForm userId={userId} onAssigned={refresh} />
        </div>
      )}
      <MutationConfirmDialog
        open={removing.target !== null}
        onClose={removing.close}
        mutation={remove}
        title="Gỡ vai trò?"
        description={`Người dùng sẽ mất các quyền đến từ vai trò ${removing.target?.roleName ?? ''}.`}
        confirmLabel="Gỡ"
        destructive
        onConfirm={() => void confirmRemove()}
      />
    </Panel>
  )
}

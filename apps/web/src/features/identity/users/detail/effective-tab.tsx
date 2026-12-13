import { useQuery } from '@connectrpc/connect-query'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { Panel, PanelHeader, SearchInput } from '@vietstar/ui'
import { useState } from 'react'
import { EffectivePermissionsTable } from '../../../../components/identity-labels'
import { QueryState } from '../../../../components/states'
import { PermissionInspector } from './permission-inspector'

const NO_EFFECTIVE: EffectivePermission[] = []

/** PBAC inspection: the server's effective permission set plus a single-permission check. */

export function EffectiveTab({ userId }: { userId: string }) {
  const effective = useQuery(PermissionService.method.getEffectivePermissions, { userId })
  const [filter, setFilter] = useState('')
  const permissions = effective.data?.permissions ?? NO_EFFECTIVE
  const needle = filter.trim().toLowerCase()
  const filtered = needle ? permissions.filter((p) => p.code.toLowerCase().includes(needle)) : permissions

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
      <Panel>
        <PanelHeader
          title="Quyền hiệu lực"
          description="Tổng hợp quyền từ các vai trò và quyền cấp trực tiếp còn hiệu lực."
          actions={
            <SearchInput
              id="effective-filter"
              label="Lọc theo mã quyền"
              className="w-64 min-w-0 flex-none"
              inputClassName="h-8 font-mono"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          }
        />
        <QueryState query={effective} compact skeleton={{ columns: 4 }}>
          <EffectivePermissionsTable
            label="Quyền hiệu lực"
            permissions={filtered}
            emptyText={needle ? 'Không có quyền nào khớp bộ lọc.' : 'Người dùng chưa có quyền nào.'}
            className="rounded-none border-0"
          />
        </QueryState>
      </Panel>
      {effective.data && <PermissionInspector permissions={permissions} />}
    </div>
  )
}

import { useQuery } from '@connectrpc/connect-query'
import type { EffectivePermission } from '@vietstar/api-client/identity'
import { PermissionService } from '@vietstar/api-client/identity/permissions'
import { Panel, PanelHeader, SearchInput } from '@vietstar/ui'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { EffectivePermissionsTable } from '../../../../components/identity-labels'
import { QueryState } from '../../../../components/states'
import { PermissionInspector } from './permission-inspector'

const NO_EFFECTIVE: EffectivePermission[] = []

/** PBAC inspection: the server's effective permission set plus a single-permission check. */

export function EffectiveTab({ userId }: { userId: string }) {
  const { t } = useTranslation()
  const effective = useQuery(PermissionService.method.getEffectivePermissions, { userId })
  const [filter, setFilter] = useState('')
  const permissions = effective.data?.permissions ?? NO_EFFECTIVE
  const needle = filter.trim().toLowerCase()
  const filtered = needle ? permissions.filter((p) => p.code.toLowerCase().includes(needle)) : permissions

  return (
    <div className="grid items-start gap-4 lg:grid-cols-[1fr_360px]">
      <Panel>
        <PanelHeader
          title={t('users.effective.title')}
          description={t('users.effective.description')}
          actions={
            <SearchInput
              id="effective-filter"
              label={t('ui.userDetail.filterLabel')}
              className="w-64 min-w-0 flex-none"
              inputClassName="h-8 font-mono"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          }
        />
        <QueryState query={effective} compact skeleton={{ columns: 4 }}>
          <EffectivePermissionsTable
            label={t('users.effective.title')}
            permissions={filtered}
            emptyText={needle ? t('ui.userDetail.noMatch') : t('users.effective.empty')}
            className="rounded-none border-0"
          />
        </QueryState>
      </Panel>
      {effective.data && <PermissionInspector permissions={permissions} />}
    </div>
  )
}

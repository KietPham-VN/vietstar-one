import type { JSX } from 'react'
import { useQuery } from '@connectrpc/connect-query'
import { Link } from '@tanstack/react-router'
import { type Role, RoleService } from '@vietstar/api-client/identity/roles'
import {
  type AppColumns,
  Badge,
  buttonClasses,
  createAppColumnHelper,
  DataTable,
  EmptyState,
  FilterToolbar,
  PageHeader,
  SearchInput,
} from '@vietstar/ui'
import { ChevronRight, Lock, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCan } from '../../../auth/current-user-context'
import { QueryState } from '../../../components/states'
import { P } from '../../../lib/permissions'

const helper = createAppColumnHelper<Role>()
const NO_ROLES: Role[] = []

export function RolesListPage(): JSX.Element {
  const { t } = useTranslation()
  const can = useCan()
  const roles = useQuery(RoleService.method.listRoles, {})
  const [filter, setFilter] = useState('')
  const all = roles.data?.roles ?? NO_ROLES
  const needle = filter.trim().toLowerCase()
  const rows = needle ? all.filter((r) => `${r.name} ${r.description}`.toLowerCase().includes(needle)) : all

  const columns: AppColumns<Role> = useMemo(
    () =>
      helper.columns([
        helper.accessor('name', {
          header: () => t('fields.name'),
          cell: (info) => (
            <div className="min-w-0">
              <Link
                to="/admin/roles/$roleId"
                params={{ roleId: info.row.original.id }}
                className="text-label-lg text-foreground hover:text-primary hover:underline"
              >
                {info.getValue()}
              </Link>
              {info.row.original.description && <p className="max-w-xl truncate text-body-sm text-muted">{info.row.original.description}</p>}
            </div>
          ),
        }),
        helper.display({
          id: 'permissions',
          header: () => t('roles.permissionCount'),
          meta: { numeric: true },
          cell: (info) => info.row.original.permissionCodes.length,
        }),
        helper.display({
          id: 'type',
          header: () => t('ui.roles.type'),
          cell: (info) =>
            info.row.original.system ? (
              <Badge tone="info">
                <Lock aria-hidden className="size-3" />
                {t('roles.systemBadge')}
              </Badge>
            ) : (
              <Badge>{t('ui.roles.custom')}</Badge>
            ),
        }),
        helper.display({
          id: 'open',
          header: () => <span className="sr-only">{t('common.actions')}</span>,
          meta: { className: 'w-10 text-right' },
          cell: () => <ChevronRight aria-hidden className="ml-auto size-4 text-faint" />,
        }),
      ]),
    [t],
  )

  return (
    <>
      <PageHeader
        title={t('roles.title')}
        description={t('roles.description')}
        actions={
          can(P.rolesCreate) && (
            <Link to="/admin/roles/new" className={buttonClasses('primary')}>
              <Plus aria-hidden />
              {t('roles.new')}
            </Link>
          )
        }
      />
      <FilterToolbar summary={roles.data ? `${rows.length}/${all.length}` : undefined}>
        <SearchInput id="roles-filter" label={t('common.search')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </FilterToolbar>
      <QueryState query={roles} skeleton={{ columns: 3 }}>
        <DataTable
          label={t('roles.title')}
          columns={columns}
          data={rows}
          getRowId={(row) => row.id}
          empty={<EmptyState title={t('roles.empty')} />}
        />
      </QueryState>
    </>
  )
}
